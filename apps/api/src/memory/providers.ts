import { z } from 'zod';
import { MemoryError } from './store.js';

export const llmProviderSchema = z.enum(['openai', 'deepseek', 'kimi', 'glm']);
export type LlmProvider = z.infer<typeof llmProviderSchema>;
export const llmProviders = [
  { value: 'openai', label: 'OpenAI / 兼容接口', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4.1-mini'] },
  { value: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'] },
  { value: 'kimi', label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k3.1-pro', 'kimi-k2.6'] },
  { value: 'glm', label: 'GLM（智谱）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-5.4', 'glm-5.3-flash'] },
] as const;
export const embeddingProviderSchema = z.enum(['openai', 'glm', 'bailian', 'siliconflow']);
export type EmbeddingProvider = z.infer<typeof embeddingProviderSchema>;
export const embeddingProviders = [
  { value: 'openai', label: 'OpenAI / 兼容接口', baseUrl: 'https://api.openai.com/v1', models: ['text-embedding-3-small', 'text-embedding-3-large'] },
  { value: 'glm', label: 'GLM（智谱）', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['embedding-3'] },
  { value: 'bailian', label: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['text-embedding-v4', 'text-embedding-v3'] },
  { value: 'siliconflow', label: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', models: ['Qwen/Qwen3-Embedding-8B', 'BAAI/bge-m3'] },
] as const;
export interface EmbeddingSettings { provider?: EmbeddingProvider; model: string; baseUrl: string; apiKey: string; dimensions: number | null }
export function embeddingBaseUrl(s: EmbeddingSettings) {
  return s.baseUrl || embeddingProviders.find(p => p.value === (s.provider ?? 'openai'))!.baseUrl;
}
export function embeddingConfigured(s: EmbeddingSettings) {
  let host: string;
  try { host = new URL(embeddingBaseUrl(s)).hostname; } catch { return false; }
  const official = embeddingProviders.some(p => new URL(p.baseUrl).hostname === host)
    || host.endsWith('.maas.aliyuncs.com') || host === 'dashscope-intl.aliyuncs.com' || host === 'api.siliconflow.com';
  return Boolean(s.model && (s.apiKey || (!official && s.baseUrl)));
}
export function embeddingSearchQuery(query: string, settings: EmbeddingSettings): string {
  // Qwen recommends task instructions for retrieval queries, while stored documents stay unchanged.
  // Apply this only to explicit Qwen3 text embedding IDs; other models retain their own input format.
  if (!/^(?:Qwen\/)?Qwen3-Embedding-(?:0\.6|4|8)B$/i.test(settings.model)) return query;
  return `Instruct: Given a search query, retrieve relevant personal or business memories that answer the query\nQuery: ${query}`;
}
export interface ExtractionSettings { provider?: LlmProvider; model: string; baseUrl: string; apiKey: string }
export function llmBaseUrl(s: ExtractionSettings) {
  return s.baseUrl || llmProviders.find(p => p.value === (s.provider ?? 'openai'))!.baseUrl;
}
export function llmConfigured(s: ExtractionSettings) {
  let host: string;
  try { host = new URL(llmBaseUrl(s)).hostname; } catch { return false; }
  const official = llmProviders.some(p => new URL(p.baseUrl).hostname === host) || host === 'api.moonshot.ai';
  return Boolean(s.model && (s.apiKey || (!official && s.baseUrl)));
}

// Model-instance extension supported by Mem0's public langchain provider.
// This keeps provider-specific HTTP behavior outside the SDK and business routes.
type ModelMessage = { content: unknown; getType?: () => string; _getType?: () => string };
const extracted = z.object({ memory: z.array(z.object({ text: z.string().trim().min(1).max(10000) }).passthrough()) }).passthrough();
export class ExtractionModel {
  readonly response_format = { type: 'json_object' };
  readonly modelId: string;
  constructor(private settings: ExtractionSettings, private fetchImpl: typeof fetch = fetch) { this.modelId = settings.model; }
  async invoke(messages: ModelMessage[]) {
    const s = this.settings, provider = s.provider ?? 'openai';
    const version = s.model.toLowerCase().match(/^glm-(\d+)(?:\.(\d+))?/);
    const modernGlm = !version || Number(version[1]) > 5 || (Number(version[1]) === 5 && Number(version[2] ?? 0) >= 3);
    const effort = (provider === 'deepseek' && /^(deepseek-flash|deepseek-v4)/i.test(s.model))
      || (provider === 'kimi' && /^kimi-k3/i.test(s.model)) || (provider === 'glm' && modernGlm);
    const body = {
      model: s.model, stream: false,
      ...(provider === 'kimi' && /^kimi-k3/i.test(s.model) ? { max_completion_tokens: 16384 } : { max_tokens: 16384 }),
      messages: messages.map(message => {
        const type = message.getType?.() ?? message._getType?.();
        const role = type === 'human' ? 'user' : type === 'ai' ? 'assistant' : type;
        if (!['system', 'user', 'assistant'].includes(role ?? '') || typeof message.content !== 'string') {
          throw new MemoryError(502, 'MEMORY_PROVIDER_ERROR', '记忆提炼消息格式无效');
        }
        return { role, content: message.content };
      }),
      // Older GLM models do not accept response_format; the Mem0 prompt still specifies the JSON schema.
      ...(provider !== 'glm' || modernGlm ? { response_format: this.response_format } : {}),
      ...(effort ? { reasoning_effort: 'low' } : {}),
    };
    try {
      const response = await this.fetchImpl(`${llmBaseUrl(s).replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey || 'local-provider'}` }, body: JSON.stringify(body),
      });
      if (!response.ok) { await response.body?.cancel(); throw new Error('Provider request failed'); }
      // Bound the response, including reasoning text that will never become memory.
      const reader = response.body?.getReader(); if (!reader) throw new Error('Missing response');
      const parts: Uint8Array[] = []; let bytes = 0;
      while (true) {
        const part = await reader.read(); if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 4 * 1024 * 1024) { await reader.cancel(); throw new Error('Response too large'); }
        parts.push(part.value);
      }
      const result = JSON.parse(Buffer.concat(parts).toString()) as { choices?: Array<{ finish_reason?: string; message?: { content?: unknown; refusal?: unknown } }> };
      const choice = result.choices?.[0], content = choice?.message?.content;
      if (typeof content !== 'string' || choice?.message?.refusal || (choice?.finish_reason && choice.finish_reason !== 'stop')) throw new Error('Incomplete extraction');
      const json = content.trim().replace(/^<think>[\s\S]*?<\/think>\s*/i, '').replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
      extracted.parse(JSON.parse(json));
      return { content: json };
    } catch {
      // Do not propagate upstream bodies, reasoning, input text or provider credentials.
      throw new MemoryError(502, 'MEMORY_PROVIDER_ERROR', '记忆提炼失败，请检查模型、密钥及接口配置后重试');
    }
  }
}
