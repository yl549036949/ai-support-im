import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { encryptAccountApiKey, decryptAccountApiKey } from '../security.js';
import { MemoryError, type MemoryStore } from './store.js';
import { llmProviderSchema, llmConfigured, llmProviders, embeddingProviderSchema, embeddingConfigured, embeddingProviders, embeddingBaseUrl, type ExtractionSettings, type EmbeddingSettings } from './providers.js';

export interface MemoryModels {
  enabled: boolean;
  llm: ExtractionSettings;
  embedding: EmbeddingSettings;
}
export function environmentMemoryModels(): MemoryModels {
  const provider = llmProviderSchema.safeParse(process.env.MEMORY_LLM_PROVIDER || 'openai');
  if (!provider.success) throw new MemoryError(503, 'MEMORY_SETTINGS_UNAVAILABLE', '记忆提炼服务商配置无效');
  const embeddingProvider = embeddingProviderSchema.safeParse(process.env.MEMORY_EMBEDDING_PROVIDER || 'openai');
  if (!embeddingProvider.success) throw new MemoryError(503, 'MEMORY_SETTINGS_UNAVAILABLE', '记忆向量服务商配置无效');
  return { enabled: process.env.MEMORY_ENABLED === 'true',
    llm: { provider: provider.data, model: process.env.MEMORY_LLM_MODEL ?? '', baseUrl: process.env.MEMORY_LLM_BASE_URL ?? '', apiKey: process.env.MEMORY_LLM_API_KEY ?? '' },
    embedding: { provider: embeddingProvider.data, model: process.env.MEMORY_EMBEDDING_MODEL ?? '', baseUrl: process.env.MEMORY_EMBEDDING_BASE_URL ?? '', apiKey: process.env.MEMORY_EMBEDDING_API_KEY ?? '', dimensions: process.env.MEMORY_EMBEDDING_DIMENSIONS ? Number(process.env.MEMORY_EMBEDDING_DIMENSIONS) : null } };
}
export const modelsConfigured = (s: MemoryModels) => Boolean(llmConfigured(s.llm) && embeddingConfigured(s.embedding));
const url = z.string().trim().max(2000).refine(value => {
  if (!value) return true;
  try { const parsed = new URL(value); return ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password && !parsed.search && !parsed.hash; }
  catch { return false; }
}, '接口地址须为 HTTP / HTTPS 地址，不能包含账号、密码或查询参数');
const modelFields = { model: z.string().trim().max(200).optional(), baseUrl: url.optional(), apiKey: z.string().trim().min(1).max(4096).nullable().optional() };
export const memorySettingsSchema = z.object({ enabled: z.boolean().optional(),
  llm: z.object({ ...modelFields, provider: llmProviderSchema.optional() }).strict().optional(),
  embedding: z.object({ ...modelFields, provider: embeddingProviderSchema.optional(), dimensions: z.number().int().min(1).max(32768).nullable().optional() }).strict().optional(),
}).strict().refine(s => s.enabled !== undefined || (s.llm && Object.keys(s.llm).length) || (s.embedding && Object.keys(s.embedding).length), '至少修改一项记忆配置');

function profile(s: MemoryModels) {
  return JSON.stringify({ provider: s.embedding.provider ?? 'openai', model: s.embedding.model, baseUrl: embeddingBaseUrl(s.embedding).replace(/\/+$/, ''), dimensions: s.embedding.dimensions });
}
function sameProfile(stored: string, expected: string) {
  try {
    // Profiles written before provider selection represent an OpenAI-compatible endpoint.
    const a = JSON.parse(stored), b = JSON.parse(expected);
    return (a.provider ?? 'openai') === b.provider && a.model === b.model && a.baseUrl === b.baseUrl && a.dimensions === b.dimensions;
  } catch { return false; }
}
export class MemorySettings {
  constructor(private storage: () => MemoryStore, private directory: string) {}
  private row() { return this.storage().db.prepare('SELECT encrypted,updated_at FROM memory_settings WHERE id=1').get(); }
  models(): MemoryModels {
    const row = this.row();
    if (!row) return environmentMemoryModels();
    try {
      const s = JSON.parse(decryptAccountApiKey(String(row.encrypted))) as MemoryModels;
      return { ...s, llm: { ...s.llm, provider: llmProviderSchema.parse(s.llm.provider ?? 'openai') },
        embedding: { ...s.embedding, provider: embeddingProviderSchema.parse(s.embedding.provider ?? 'openai') } };
    }
    catch { throw new MemoryError(503, 'MEMORY_SETTINGS_UNAVAILABLE', '记忆配置读取失败，请检查服务端加密密钥'); }
  }
  hasVectors(): boolean {
    for (const name of ['vectors.db', 'vectors_entities.db']) {
      const path = resolve(this.directory, name); if (!existsSync(path)) continue;
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='vectors'").get()
          && db.prepare('SELECT 1 FROM vectors LIMIT 1').get()) return true;
      } finally { db.close(); }
    }
    return false;
  }
  view() {
    const s = this.models(), row = this.row();
    return { enabled: s.enabled, configured: modelsConfigured(s), source: row ? 'DATABASE' : 'ENVIRONMENT', updatedAt: row ? String(row.updated_at) : null,
      llm: { provider: s.llm.provider ?? 'openai', model: s.llm.model, baseUrl: s.llm.baseUrl, hasApiKey: Boolean(s.llm.apiKey) },
      embedding: { provider: s.embedding.provider ?? 'openai', model: s.embedding.model, baseUrl: s.embedding.baseUrl, dimensions: s.embedding.dimensions, hasApiKey: Boolean(s.embedding.apiKey) },
      embeddingLocked: this.hasVectors() };
  }
  save(input: z.infer<typeof memorySettingsSchema>) {
    const current = this.models();
    const providerChanged = input.llm?.provider !== undefined && input.llm.provider !== current.llm.provider;
    const defaultUrl = llmProviders.find(p => p.value === input.llm?.provider)?.baseUrl ?? '';
    const embeddingChanged = input.embedding?.provider !== undefined && input.embedding.provider !== current.embedding.provider;
    const embeddingDefaultUrl = embeddingProviders.find(p => p.value === input.embedding?.provider)?.baseUrl ?? '';
    const next: MemoryModels = { enabled: input.enabled ?? current.enabled,
      llm: { ...current.llm, ...input.llm,
        ...(providerChanged ? { model: input.llm?.model ?? '', baseUrl: input.llm?.baseUrl ?? defaultUrl } : {}),
        apiKey: input.llm?.apiKey === undefined ? (providerChanged ? '' : current.llm.apiKey) : input.llm.apiKey ?? '' },
      embedding: { ...current.embedding, ...input.embedding,
        ...(embeddingChanged ? { model: input.embedding?.model ?? '', baseUrl: input.embedding?.baseUrl ?? embeddingDefaultUrl, dimensions: input.embedding?.dimensions ?? null } : {}),
        apiKey: input.embedding?.apiKey === undefined ? (embeddingChanged ? '' : current.embedding.apiKey) : input.embedding.apiKey ?? '' } };
    const binding = this.storage().db.prepare('SELECT profile FROM memory_embedding_binding WHERE id=1').get();
    if (this.hasVectors() && !sameProfile(String(binding?.profile ?? profile(current)), profile(next))) {
      throw new MemoryError(409, 'MEMORY_EMBEDDING_LOCKED', '已有记忆，不能直接更换向量服务商、模型、接口地址或维度；请先迁移数据。仍可更换向量 API Key 或提炼模型');
    }
    this.storage().db.prepare('INSERT INTO memory_settings VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET encrypted=excluded.encrypted,updated_at=excluded.updated_at')
      .run(encryptAccountApiKey(JSON.stringify(next)), new Date().toISOString());
    return this.view();
  }
  // Bind the embedding identity independently of environment overrides on restart.
  prepare() {
    const s = this.models(); if (!modelsConfigured(s)) return;
    const db = this.storage().db, next = profile(s);
    const previous = db.prepare('SELECT profile FROM memory_embedding_binding WHERE id=1').get();
    if (this.hasVectors() && previous && !sameProfile(String(previous.profile), next)) throw new MemoryError(503, 'MEMORY_EMBEDDING_MISMATCH', '当前向量模型与已有记忆不匹配，请恢复原配置或迁移数据');
    if (!previous || previous.profile !== next) db.prepare('INSERT INTO memory_embedding_binding VALUES (1,?) ON CONFLICT(id) DO UPDATE SET profile=excluded.profile').run(next);
  }
}
