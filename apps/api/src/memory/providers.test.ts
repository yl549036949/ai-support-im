import { afterEach, describe, expect, it, vi } from 'vitest';
import { environmentMemoryModels } from './config.js';
import { ExtractionModel, llmBaseUrl, llmConfigured, embeddingBaseUrl, embeddingConfigured, embeddingSearchQuery } from './providers.js';

afterEach(() => vi.unstubAllEnvs());
describe('embedding providers', () => {
  it('formats Qwen3 retrieval queries without changing other embedding models', () => {
    const input = '用户偏好哪种语言？';
    for (const model of ['Qwen/Qwen3-Embedding-8B', 'Qwen/Qwen3-Embedding-4B', 'Qwen/Qwen3-Embedding-0.6B', 'Qwen3-Embedding-8B']) {
      const formatted = embeddingSearchQuery(input, { model, baseUrl: '', apiKey: '', dimensions: null });
      expect(formatted).toBe('Instruct: Given a search query, retrieve relevant personal or business memories that answer the query\nQuery: ' + input);
    }
    for (const model of ['text-embedding-3-small', 'embedding-3', 'BAAI/bge-m3', 'Qwen/Qwen3-VL-Embedding-8B', 'text-embedding-v4']) {
      expect(embeddingSearchQuery(input, { model, baseUrl: '', apiKey: '', dimensions: null })).toBe(input);
    }
  });
  it.each([
    ['openai', 'https://api.openai.com/v1'], ['glm', 'https://open.bigmodel.cn/api/paas/v4'],
    ['bailian', 'https://dashscope.aliyuncs.com/compatible-mode/v1'], ['siliconflow', 'https://api.siliconflow.cn/v1'],
  ] as const)('resolves %s defaults and keeps extraction and ambient credentials separate', (provider, baseUrl) => {
    vi.stubEnv('MEMORY_LLM_PROVIDER', 'openai'); vi.stubEnv('MEMORY_LLM_API_KEY', 'private-extraction-key');
    vi.stubEnv('MEMORY_EMBEDDING_PROVIDER', provider); vi.stubEnv('MEMORY_EMBEDDING_BASE_URL', '');
    vi.stubEnv('MEMORY_EMBEDDING_MODEL', 'configured-model'); vi.stubEnv('MEMORY_EMBEDDING_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', 'unrelated-key');
    const s = environmentMemoryModels().embedding;
    expect(s.provider).toBe(provider); expect(embeddingBaseUrl(s)).toBe(baseUrl);
    expect(s.apiKey).toBe(''); expect(embeddingConfigured(s)).toBe(false);
    expect(embeddingConfigured({ ...s, apiKey: 'vector-key' })).toBe(true);
    expect(embeddingConfigured({ ...s, baseUrl: 'http://127.0.0.1:1234/v1' })).toBe(true);
  });
  it('rejects unknown providers and does not treat official workspace URLs as unauthenticated local services', () => {
    vi.stubEnv('MEMORY_LLM_PROVIDER', 'openai'); vi.stubEnv('MEMORY_EMBEDDING_PROVIDER', 'deepseek');
    expect(() => environmentMemoryModels()).toThrowError(/向量服务商配置无效/);
    const s = { model: 'text-embedding-v4', apiKey: '', baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', dimensions: null };
    expect(embeddingConfigured(s)).toBe(false);
    expect(embeddingConfigured({ ...s, baseUrl: 'not-a-url', apiKey: 'test-key' })).toBe(false);
  });
});
describe('named extraction providers', () => {
  it.each([
    ['deepseek', 'https://api.deepseek.com'], ['kimi', 'https://api.moonshot.cn/v1'], ['glm', 'https://open.bigmodel.cn/api/paas/v4'],
  ] as const)('uses %s defaults without borrowing another provider key', (provider, baseUrl) => {
    vi.stubEnv('MEMORY_LLM_PROVIDER', provider); vi.stubEnv('MEMORY_LLM_BASE_URL', '');
    vi.stubEnv('MEMORY_LLM_MODEL', 'configured-model'); vi.stubEnv('MEMORY_LLM_API_KEY', '');
    vi.stubEnv('OPENAI_API_KEY', 'unrelated-private-key');
    const settings = environmentMemoryModels().llm;
    expect(llmBaseUrl(settings)).toBe(baseUrl); expect(settings.apiKey).toBe(''); expect(llmConfigured(settings)).toBe(false);
    expect(llmConfigured({ ...settings, apiKey: 'provider-key' })).toBe(true);
    expect(llmConfigured({ ...settings, baseUrl: 'http://127.0.0.1:1234/v1' })).toBe(true);
  });
  it('fails closed on unknown environment providers and invalid URLs', () => {
    vi.stubEnv('MEMORY_LLM_PROVIDER', 'unsupported');
    expect(() => environmentMemoryModels()).toThrowError(/服务商配置无效/);
    expect(llmConfigured({ model: 'x', apiKey: 'key', baseUrl: 'not a URL' })).toBe(false);
  });
  it.each([
    { name: 'blank content', content: '   ' },
    { name: 'reasoning only', reasoning_content: '{"memory":[{"text":"not an answer"}]}' },
    { name: 'invalid JSON', content: 'invalid output' },
    { name: 'invalid memory schema', content: '{"facts":["not the expected schema"]}' },
    { name: 'truncated JSON', content: '{"memory":[{"text":"partial"}]}', finish: 'length' },
    { name: 'refusal', content: '{"memory":[]}', refusal: 'refused' },
  ])('rejects $name rather than silently accepting zero memories', async value => {
    const call = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ finish_reason: value.finish ?? 'stop', message: {
      content: value.content, reasoning_content: value.reasoning_content, refusal: value.refusal,
    } }] }));
    const model = new ExtractionModel({ provider: 'deepseek', model: 'deepseek-flash', apiKey: 'fake-key', baseUrl: 'https://model.example.com/v1' }, call);
    await expect(model.invoke([{ getType: () => 'system', content: 'Return JSON' }, { getType: () => 'human', content: 'Business input' }]))
      .rejects.toMatchObject({ status: 502, code: 'MEMORY_PROVIDER_ERROR' });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[1]?.redirect).toBe('error');
  });
  it('does not return upstream credential-bearing error bodies', async () => {
    const call = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: 'private-key-in-error' }, { status: 401 }));
    const model = new ExtractionModel({ provider: 'kimi', model: 'kimi-k3.1-pro', apiKey: 'fake-key', baseUrl: 'https://model.example.com/v1' }, call);
    try { await model.invoke([{ getType: () => 'human', content: 'input' }]); throw new Error('Expected rejection'); }
    catch (error) { expect(error).toMatchObject({ code: 'MEMORY_PROVIDER_ERROR' }); expect(String(error)).not.toContain('private-key-in-error'); }
  });
  it('accepts a valid empty extraction without inventing memory records', async () => {
    const call = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"memory":[]}' } }] }));
    const model = new ExtractionModel({ provider: 'glm', model: 'glm-5.4', apiKey: 'fake-key', baseUrl: 'https://model.example.com/v1' }, call);
    expect(await model.invoke([{ getType: () => 'human', content: 'No new facts' }])).toEqual({ content: '{"memory":[]}' });
  });
});
