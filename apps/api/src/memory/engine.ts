import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Memory as Mem0Memory } from 'mem0ai/oss';
import type { MessageMetadata } from '../types.js';
import { MemoryError } from './store.js';
import { environmentMemoryModels, modelsConfigured, type MemoryModels } from './config.js';
import { ExtractionModel, embeddingSearchQuery } from './providers.js';
import { EmbeddingModel } from './embeddings.js';

export interface MemoryItem {
  id: string; memory: string; metadata: MessageMetadata; createdAt?: string; updatedAt?: string; score?: number;
}
export interface MemoryInput { messages: Array<{ role: 'user' | 'assistant'; content: string }>; infer: boolean; metadata?: MessageMetadata | null }
export interface MemoryEngine {
  add(spaceId: string, input: MemoryInput): Promise<MemoryItem[]>;
  list(spaceId: string, limit: number): Promise<MemoryItem[]>;
  search(spaceId: string, query: string, limit: number): Promise<MemoryItem[]>;
  get(spaceId: string, id: string): Promise<MemoryItem>;
  update(spaceId: string, id: string, text: string): Promise<MemoryItem>;
  delete(spaceId: string, id: string): Promise<void>;
}
export function memoryConfiguration(models = environmentMemoryModels()) {
  return { configured: modelsConfigured(models), engine: 'mem0-oss', maxMetadataBytes: 16384, maxPage: 200, maxPageSize: 50 };
}

// A single persistent Mem0 instance; every operation applies our private scope.
// Client metadata is nested to keep it separate from Mem0 identity/control keys.
export class Mem0Engine implements MemoryEngine {
  private pending?: Promise<Mem0Memory>;
  private fingerprint = '';
  private embeddingFailures = new AsyncLocalStorage<Map<string, MemoryError>>();
  constructor(private readonly dataDirectory: string, private readonly models: () => MemoryModels = environmentMemoryModels) {}
  private async sdk(): Promise<Mem0Memory> {
    const settings = this.models();
    if (!memoryConfiguration(settings).configured) throw new MemoryError(503, 'MEMORY_NOT_CONFIGURED', '记忆服务未配置，请在系统设置中配置提炼模型与向量模型');
    const fingerprint = JSON.stringify({ llm: settings.llm, embedding: settings.embedding });
    if (fingerprint !== this.fingerprint) { this.pending = undefined; this.fingerprint = fingerprint; }
    if (!this.pending) this.pending = (async () => {
      const dir = resolve(this.dataDirectory); mkdirSync(dir, { recursive: true, mode: 0o700 });
      process.env.MEM0_TELEMETRY = 'false';
      process.env.MEM0_DIR = resolve(dir, 'sdk');
      const { Memory } = await import('mem0ai/oss');
      return new Memory({
        llm: settings.llm.provider && settings.llm.provider !== 'openai'
          ? { provider: 'langchain', config: { model: new ExtractionModel(settings.llm) } }
          : { provider: 'openai', config: { apiKey: settings.llm.apiKey || 'local-provider',
            baseURL: settings.llm.baseUrl || undefined, model: settings.llm.model, timeout: 60000 } },
        embedder: { provider: 'langchain', config: { model: new EmbeddingModel(settings.embedding, (texts, error) => {
          const failures = this.embeddingFailures.getStore();
          for (const text of texts) { if (error) failures?.set(text, error); else failures?.delete(text); }
        }) } },
        vectorStore: { provider: 'memory', config: { dbPath: resolve(dir, 'vectors.db'), collectionName: 'blank_desk_memories',
          ...(settings.embedding.dimensions ? { dimension: settings.embedding.dimensions } : {}) } },
        historyStore: { provider: 'sqlite', config: { historyDbPath: resolve(dir, 'history.db') } },
      });
    })().catch(() => { this.pending = undefined; throw new MemoryError(503, 'MEMORY_UNAVAILABLE', '记忆服务初始化失败，请检查服务端模型配置'); });
    return this.pending;
  }
  private normalize(value: { id: string; memory: string; metadata?: Record<string, unknown>; createdAt?: string; updatedAt?: string; score?: number }): MemoryItem {
    return { id: value.id, memory: value.memory, metadata: (value.metadata?.business ?? {}) as MessageMetadata,
      createdAt: value.createdAt, updatedAt: value.updatedAt, score: value.score };
  }
  async add(spaceId: string, input: MemoryInput) {
    const sdk = await this.sdk();
    const response = await this.embeddingFailures.run(new Map(), async () => {
      const response = await sdk.add(input.messages, { userId: spaceId, infer: input.infer, metadata: { business: input.metadata ?? {} } });
      // Mem0 may catch embedding errors and return zero/partial results. Preserve the upstream failure.
      const unresolved = this.embeddingFailures.getStore()!.values().next().value;
      if (unresolved) throw unresolved;
      return response;
    });
    return Promise.all(response.results.map(item => this.get(spaceId, item.id)));
  }
  async list(spaceId: string, limit: number) {
    const result = await (await this.sdk()).getAll({ filters: { user_id: spaceId }, topK: limit });
    return result.results.map(item => this.normalize(item));
  }
  async search(spaceId: string, query: string, limit: number) {
    const result = await (await this.sdk()).search(embeddingSearchQuery(query, this.models().embedding), { filters: { user_id: spaceId }, topK: limit });
    return result.results.map(item => this.normalize(item));
  }
  async get(spaceId: string, id: string) {
    const result = await (await this.sdk()).get(id) as ({ user_id?: string } & Parameters<Mem0Engine['normalize']>[0]) | null;
    if (!result || result.user_id !== spaceId) throw new MemoryError(404, 'MEMORY_NOT_FOUND', '记忆不存在或不属于当前空间');
    return this.normalize(result);
  }
  async update(spaceId: string, id: string, text: string) {
    await this.get(spaceId, id); await (await this.sdk()).update(id, { text }); return this.get(spaceId, id);
  }
  async delete(spaceId: string, id: string) { await this.get(spaceId, id); await (await this.sdk()).delete(id); }
}
