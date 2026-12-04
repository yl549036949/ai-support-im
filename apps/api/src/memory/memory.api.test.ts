import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { Store } from '../db.js';
import { createApplication } from '../server.js';
import { allPermissions } from '../permissions.js';
import { MemoryError, MemoryStore } from './store.js';
import type { MemoryEngine, MemoryInput, MemoryItem } from './engine.js';
import { MemorySettings, memorySettingsSchema } from './config.js';
import { encryptAccountApiKey } from '../security.js';

class TestEngine implements MemoryEngine {
  readonly items = new Map<string, Map<string, MemoryItem>>();
  records(s: string) { if (!this.items.has(s)) this.items.set(s, new Map()); return this.items.get(s)!; }
  async add(s: string, input: MemoryInput) { return input.messages.map(m => { const item = { id: randomUUID(), memory: m.content, metadata: input.metadata ?? {} }; this.records(s).set(item.id, item); return item; }); }
  async list(s: string, limit: number) { return [...this.records(s).values()].slice(0, limit); }
  async search(s: string, query: string, limit: number) { return (await this.list(s, 100)).filter(m => m.memory.includes(query)).slice(0, limit); }
  async get(s: string, id: string) { const item = this.records(s).get(id); if (!item) throw new MemoryError(404, 'MEMORY_NOT_FOUND', '记忆不存在'); return item; }
  async update(s: string, id: string, text: string) { const item = await this.get(s, id); item.memory = text; return item; }
  async delete(s: string, id: string) { await this.get(s, id); this.records(s).delete(id); }
}
const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); vi.unstubAllEnvs(); });
function fixture(realEngine = false) {
  vi.stubEnv('MEMORY_ENABLED', 'true');
  vi.stubEnv('MEMORY_LLM_PROVIDER', 'openai');
  vi.stubEnv('MEMORY_EMBEDDING_PROVIDER', 'openai');
  for (const name of ['MEMORY_LLM_MODEL', 'MEMORY_LLM_API_KEY', 'MEMORY_LLM_BASE_URL', 'MEMORY_EMBEDDING_MODEL', 'MEMORY_EMBEDDING_API_KEY', 'MEMORY_EMBEDDING_BASE_URL', 'MEMORY_EMBEDDING_DIMENSIONS']) vi.stubEnv(name, '');
  const dir = mkdtempSync(join(tmpdir(), 'memory-api-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(':memory:'); store.initializeAdministrator({ username: 'memory-admin', password: 'memory-password' });
  const project = store.createProject({ name: '记忆项目', idleTimeoutMinutes: 999 });
  const ai = store.createAccount({ projectId: project.id, username: 'memory-ai', displayName: 'AI', role: 'ROBOT' });
  const peer = store.createAccount({ projectId: project.id, username: 'memory-peer', displayName: '另一 AI', role: 'ROBOT' });
  const member = store.createAccount({ projectId: project.id, username: 'memory-member', displayName: '成员', role: 'AGENT', password: 'memory-password' });
  const memoryStore = new MemoryStore(':memory:'), engine = new TestEngine();
  const app = createApplication({ store, memoryStore, ...(realEngine ? {} : { memoryEngine: engine }), memoryDirectory: dir, uploadDirectory: dir });
  cleanup.push(() => { app.memoryService.close(); store.db.close(); });
  cleanup.push(() => new Promise<void>(resolve => app.io.close(() => resolve())));
  const auth = `Bearer ${store.createSession(store.getAccountByUsername('memory-admin')!.id).token}`;
  const createShared = () => request(app.app).post('/api/admin/memory/spaces').set('Authorization', auth).send({ name: '共享记忆' });
  const add = (key: string, extra: object = {}) => request(app.app).post('/api/memory/memories').set('x-api-key', key)
    .send({ messages: [{ role: 'user', content: '商品库存核对需要查两个仓库' }], infer: false, ...extra });
  return { ...app, dir, project, ai, peer, member, memoryStore, engine, auth, createShared, add };
}

describe('administrator memory model settings', () => {
  const path = '/api/admin/memory/settings';
  const input = { enabled: true, llm: { model: 'extract-test', baseUrl: 'https://model.example.com/v1', apiKey: 'private-extraction-test' },
    embedding: { model: 'embed-test', baseUrl: 'https://vector.example.com/v1', apiKey: 'private-embedding-test', dimensions: 3 } };
  it('restricts configuration to administrators and never returns model credentials', async () => {
    const f = fixture();
    await request(f.app).get(path).expect(401);
    const memberAuth = `Bearer ${f.store.createSession(f.member.account.id).token}`;
    await request(f.app).get(path).set('Authorization', memberAuth).expect(403);
    await request(f.app).patch(path).set('Authorization', memberAuth).send(input).expect(403);
    await request(f.app).get(path).set('x-api-key', f.ai.apiKey!).expect(401);
    const initial = await request(f.app).get(path).set('Authorization', f.auth).expect(200);
    expect(initial.body.settings).toMatchObject({ source: 'ENVIRONMENT', configured: false, llm: { hasApiKey: false } });
    expect(f.memoryStore.list()).toEqual([]);
    const saved = await request(f.app).patch(path).set('Authorization', f.auth).send(input).expect(200);
    expect(saved.headers['cache-control']).toBe('no-store');
    expect(saved.body.settings).toMatchObject({ source: 'DATABASE', configured: true, llm: { model: 'extract-test', hasApiKey: true }, embedding: { hasApiKey: true, dimensions: 3 } });
    const read = await request(f.app).get(path).set('Authorization', f.auth).expect(200);
    const raw = JSON.stringify(f.memoryStore.db.prepare('SELECT * FROM memory_settings').all());
    for (const secret of [input.llm.apiKey, input.embedding.apiKey]) {
      expect(saved.text).not.toContain(secret); expect(read.text).not.toContain(secret); expect(raw).not.toContain(secret);
    }
    const runtime = new MemorySettings(() => f.memoryStore, f.dir);
    expect(runtime.models().llm.apiKey).toBe(input.llm.apiKey);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { model: 'extract-updated' } }).expect(200);
    expect(runtime.models().llm.apiKey).toBe(input.llm.apiKey);
    const cleared = await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { apiKey: null } }).expect(200);
    expect(cleared.body.settings.llm.hasApiKey).toBe(false); expect(runtime.models().llm.apiKey).toBe('');
    await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { apiKey: '' } }).expect(400);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { baseUrl: 'https://private-secret@example.com/v1' } }).expect(400).expect(({ text }) => expect(text).not.toContain('private-secret'));
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { dimensions: -1 } }).expect(400);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ unexpected: true }).expect(400);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ enabled: false }).expect(200);
    vi.stubEnv('MEMORY_ENABLED', 'true');
    await f.add(f.ai.apiKey!).expect(503).expect(({ body }) => expect(body.code).toBe('MEMORY_DISABLED'));
  });

  it('persists encrypted settings across restart and prefers saved settings over environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-settings-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'spaces.sqlite'), store = new MemoryStore(file), settings = new MemorySettings(() => store, dir);
    settings.save(memorySettingsSchema.parse(input));
    // Configuration saved before provider selection existed must keep its key and custom URL.
    store.db.prepare('UPDATE memory_settings SET encrypted=?').run(encryptAccountApiKey(JSON.stringify(input))); store.db.close();
    vi.stubEnv('MEMORY_LLM_MODEL', 'environment-override');
    const next = new MemoryStore(file); cleanup.push(() => next.db.close());
    const restored = new MemorySettings(() => next, dir);
    expect(restored.models()).toEqual({ ...input, llm: { ...input.llm, provider: 'openai' }, embedding: { ...input.embedding, provider: 'openai' } }); expect(restored.view().source).toBe('DATABASE');
    expect(restored.view()).not.toHaveProperty('llm.apiKey'); expect(next.list()).toEqual([]);
  });

  it('locks the embedding profile for existing vectors, including after environment changes', () => {
    const f = fixture(), settings = new MemorySettings(() => f.memoryStore, f.dir);
    settings.save(memorySettingsSchema.parse(input)); settings.prepare();
    const vectors = new DatabaseSync(join(f.dir, 'vectors.db'));
    vectors.exec("CREATE TABLE vectors(id TEXT); INSERT INTO vectors VALUES ('existing-memory')"); vectors.close();
    expect(settings.view().embeddingLocked).toBe(true);
    expect(() => settings.save(memorySettingsSchema.parse({ embedding: { model: 'different-model' } }))).toThrowError(/已有记忆/);
    expect(() => settings.save(memorySettingsSchema.parse({ embedding: { dimensions: 6 } }))).toThrowError(/已有记忆/);
    expect(() => settings.save(memorySettingsSchema.parse({ embedding: { ...input.embedding, provider: 'glm' } }))).toThrowError(/已有记忆/);
    // Old persisted bindings are compatible, including custom endpoints and key rotation.
    const legacyProfile = JSON.stringify({ model: input.embedding.model, baseUrl: input.embedding.baseUrl, dimensions: 3 });
    f.memoryStore.db.prepare('UPDATE memory_embedding_binding SET profile=?').run(legacyProfile);
    expect(() => settings.prepare()).not.toThrow();
    settings.save(memorySettingsSchema.parse({ llm: { model: 'new-llm' }, embedding: { apiKey: 'rotated-embedding-key' } }));
    expect(settings.models().embedding.model).toBe('embed-test'); expect(settings.models().llm.model).toBe('new-llm');
    // A deployment environment cannot silently change the embedding identity either.
    f.memoryStore.db.exec('DELETE FROM memory_settings');
    vi.stubEnv('MEMORY_LLM_MODEL', 'env-llm'); vi.stubEnv('MEMORY_LLM_BASE_URL', 'http://127.0.0.1/v1');
    vi.stubEnv('MEMORY_EMBEDDING_MODEL', 'incompatible-env-model'); vi.stubEnv('MEMORY_EMBEDDING_BASE_URL', 'http://127.0.0.1/v1');
    expect(() => settings.prepare()).toThrowError(/不匹配/);
  });

  it('refuses configuration changes while a memory operation is active', async () => {
    const f = fixture(); let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const original = f.engine.add.bind(f.engine), add = vi.spyOn(f.engine, 'add').mockImplementation(async (...args) => { await held; return original(...args); });
    const pending = f.add(f.ai.apiKey!).then(result => result);
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    await request(f.app).patch(path).set('Authorization', f.auth).send({ enabled: false }).expect(409).expect(({ body }) => expect(body.code).toBe('MEMORY_CONFIG_BUSY'));
    expect(f.memoryStore.db.prepare('SELECT * FROM memory_settings').all()).toEqual([]);
    release(); expect((await pending).status).toBe(201);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ enabled: false }).expect(200);
    await f.add(f.ai.apiKey!).expect(503);
  });

  it('supplies provider presets and clears credentials and stale model/address when switching providers', async () => {
    const f = fixture(true);
    const presets = await request(f.app).get(path).set('Authorization', f.auth).expect(200);
    expect(presets.body.providers.map((p: { value: string }) => p.value)).toEqual(['openai', 'deepseek', 'kimi', 'glm']);
    await request(f.app).patch(path).set('Authorization', f.auth).send(input).expect(200);
    const switched = await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { provider: 'deepseek' } }).expect(200);
    expect(switched.body.settings.llm).toMatchObject({ provider: 'deepseek', model: '', baseUrl: 'https://api.deepseek.com', hasApiKey: false });
    expect(switched.body.settings.embedding.hasApiKey).toBe(true);
    const changed = await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { model: 'deepseek-flash', baseUrl: '' } }).expect(200);
    expect(changed.body.settings.configured).toBe(false);
    await f.add(f.ai.apiKey!).expect(503);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { apiKey: 'new-deepseek-key' } }).expect(200);
    const runtime = new MemorySettings(() => f.memoryStore, f.dir);
    expect(runtime.models().llm.apiKey).toBe('new-deepseek-key');
    await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { provider: 'unsupported' } }).expect(400);
    const kimi = await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { provider: 'kimi', model: 'kimi-k3.1-pro' } }).expect(200);
    expect(kimi.body.settings.llm).toMatchObject({ provider: 'kimi', baseUrl: 'https://api.moonshot.cn/v1', hasApiKey: false });
  });

  it('supplies independent vector presets and resets only the switched embedding configuration', async () => {
    const f = fixture(true), runtime = new MemorySettings(() => f.memoryStore, f.dir);
    const options = await request(f.app).get(path).set('Authorization', f.auth).expect(200);
    expect(options.body.embeddingProviders.map((p: { value: string }) => p.value)).toEqual(['openai', 'glm', 'bailian', 'siliconflow']);
    await request(f.app).patch(path).set('Authorization', f.auth).send(input).expect(200);
    const switched = await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { provider: 'glm' } }).expect(200);
    expect(switched.body.settings.embedding).toEqual({ provider: 'glm', model: '', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', dimensions: null, hasApiKey: false });
    expect(runtime.models().llm.apiKey).toBe(input.llm.apiKey);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { model: 'embedding-3', baseUrl: '' } }).expect(200)
      .expect(({ body }) => expect(body.settings.configured).toBe(false));
    await f.add(f.ai.apiKey!).expect(503);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { apiKey: 'glm-vector-key' } }).expect(200);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { dimensions: 512 } }).expect(200);
    expect(runtime.models().embedding.apiKey).toBe('glm-vector-key');
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { provider: 'deepseek' } }).expect(400);
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { provider: 'bailian', model: 'text-embedding-v4', apiKey: 'new-bailian-key' } }).expect(200);
    expect(runtime.models().embedding).toMatchObject({ provider: 'bailian', model: 'text-embedding-v4', apiKey: 'new-bailian-key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', dimensions: null });
    await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { apiKey: null } }).expect(200);
    expect(runtime.models().embedding.apiKey).toBe('');
  });

  it.each([
    { provider: 'openai', model: 'text-embedding-3-small', dimensions: 128, size: 128 },
    { provider: 'glm', model: 'embedding-3', dimensions: 512, size: 512 },
    { provider: 'bailian', model: 'text-embedding-v4', dimensions: 256, size: 256 },
    { provider: 'siliconflow', model: 'BAAI/bge-m3', dimensions: null, size: 1024 },
  ])('uses $provider embeddings for real SDK CRUD/search, dimensions and key rotation', async test => {
    const f = fixture(true), calls: Array<{ body: Record<string, unknown>; authorization?: string }> = [];
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()); calls.push({ body, authorization: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      if (req.url !== `/${test.provider}/v1/embeddings`) { res.statusCode = 404; res.end('{}'); return; }
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      res.end(JSON.stringify({ data: inputs.map((_x: unknown, index: number) => ({ index, embedding: Array(test.size).fill(0.1) })) }));
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address(); if (!address || typeof address === 'string') throw new Error('Missing provider');
    const baseUrl = `http://127.0.0.1:${address.port}/${test.provider}/v1`, logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await request(f.app).patch(path).set('Authorization', f.auth).send({ ...input,
        embedding: { provider: test.provider, model: test.model, apiKey: 'isolated-vector-key', baseUrl, dimensions: test.dimensions } }).expect(200);
      const added = await f.add(f.ai.apiKey!).expect(201), id = added.body.memories[0].id;
      const found = await request(f.app).post('/api/memory/memories/search').set('x-api-key', f.ai.apiKey!).send({ query: '仓库' }).expect(200);
      expect(found.body.memories[0].id).toBe(id);
      expect(calls.length).toBeGreaterThan(1);
      for (const call of calls) {
        expect(call.authorization).toBe('Bearer isolated-vector-key');
        expect(call.body).toMatchObject({ model: test.model, encoding_format: 'float' });
        expect(call.body.dimensions).toBe(test.dimensions ?? undefined);
      }
      await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { apiKey: 'rotated-vector-key' } }).expect(200);
      calls.length = 0;
      await request(f.app).patch(`/api/memory/memories/${id}`).set('x-api-key', f.ai.apiKey!).send({ text: '核对三个仓库' }).expect(200);
      expect(calls.length).toBeGreaterThan(0); expect(calls.every(call => call.authorization === 'Bearer rotated-vector-key')).toBe(true);
      await request(f.app).get(`/api/memory/memories/${id}`).set('x-api-key', f.ai.apiKey!).expect(200)
        .expect(({ body }) => expect(body.memory.memory).toBe('核对三个仓库'));
      await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { provider: test.provider === 'glm' ? 'openai' : 'glm', model: test.model, baseUrl, dimensions: test.dimensions } }).expect(409);
      await request(f.app).delete(`/api/memory/memories/${id}`).set('x-api-key', f.ai.apiKey!).expect(204);
    } finally { logs.mockRestore(); await new Promise<void>(resolve => provider.close(() => resolve())); }
  }, 15000);

  it.each([
    { provider: 'deepseek', model: 'deepseek-flash', prefix: '/deepseek', json: true },
    { provider: 'kimi', model: 'kimi-k3.1-pro', prefix: '/moonshot/v1', json: true },
    { provider: 'glm', model: 'glm-5.4', prefix: '/glm/api/paas/v4', json: true },
    { provider: 'glm', model: 'glm-4.7', prefix: '/glm/api/paas/v4', json: false },
    { provider: 'deepseek', model: 'deepseek-flash', prefix: '/deepseek', json: true, invalid: true },
  ])('integrates $provider / $model via the real Mem0 model-instance extension', async test => {
    const f = fixture(true), bodies: Array<Record<string, unknown>> = [], urls: string[] = [];
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()); urls.push(req.url!);
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/vectors/v1/embeddings') {
        const inputs = Array.isArray(body.input) ? body.input : [body.input];
        res.end(JSON.stringify({ data: inputs.map((_x: unknown, index: number) => ({ index, embedding: [0.4, 0.3, 0.2] })) }));
      } else if (req.url === `${test.prefix}/chat/completions`) {
        bodies.push(body); expect(req.headers.authorization).toBe('Bearer fake-provider-key');
        const memory = JSON.stringify(test.invalid ? { invalid: 'response' } : { memory: [{ text: `${test.provider} 提炼的验收记忆` }] });
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', reasoning_content: 'PRIVATE_REASONING_MUST_NOT_BE_MEMORY', content: test.json ? memory : `<think>private reasoning</think>\n\`\`\`json\n${memory}\n\`\`\`` } }] }));
      } else { res.statusCode = 404; res.end('{}'); }
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address(); if (!address || typeof address === 'string') throw new Error('Missing provider');
    const base = `http://127.0.0.1:${address.port}`, logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await request(f.app).patch(path).set('Authorization', f.auth).send({ enabled: true,
        llm: { provider: test.provider, model: test.model, baseUrl: base + test.prefix, apiKey: 'fake-provider-key' },
        embedding: { model: 'test-embedding', baseUrl: base + '/vectors/v1', apiKey: 'fake-vector-key', dimensions: 3 } }).expect(200);
      const errors = test.invalid ? vi.spyOn(console, 'error').mockImplementation(() => {}) : null;
      const result = await f.add(f.ai.apiKey!, { infer: true }).expect(test.invalid ? 502 : 201);
      errors?.mockRestore();
      if (test.invalid) {
        expect(result.body.code).toBe('MEMORY_PROVIDER_ERROR');
        expect((await request(f.app).get('/api/memory/memories').set('x-api-key', f.ai.apiKey!).expect(200)).body.memories).toEqual([]);
        return;
      }
      expect(result.body.memories[0].memory).toBe(`${test.provider} 提炼的验收记忆`);
      expect(result.text).not.toContain('PRIVATE_REASONING');
      expect(bodies[0]?.model).toBe(test.model); expect(bodies[0]?.stream).toBe(false);
      expect(bodies[0]?.response_format).toEqual(test.json ? { type: 'json_object' } : undefined);
      expect(bodies[0]?.reasoning_effort).toBe(test.json ? 'low' : undefined);
      expect(bodies[0]?.[test.provider === 'kimi' ? 'max_completion_tokens' : 'max_tokens']).toBe(16384);
      if (test.provider === 'kimi') expect(bodies[0]).not.toHaveProperty('max_tokens');
      expect(bodies[0]).not.toHaveProperty('temperature');
      expect(bodies[0]?.messages).toEqual(expect.arrayContaining([expect.objectContaining({ role: 'system' }), expect.objectContaining({ role: 'user' })]));
      const memories = await request(f.app).get('/api/memory/memories').set('x-api-key', f.ai.apiKey!).expect(200);
      expect(memories.body.memories).toHaveLength(1); expect(memories.text).not.toContain('reasoning');
      expect(urls).toContain('/vectors/v1/embeddings');
    } finally { logs.mockRestore(); await new Promise<void>(resolve => provider.close(() => resolve())); }
  }, 15000);

  it('applies saved models and rotated provider keys to the real Mem0 SDK without restarting', async () => {
    const f = fixture(true), calls: Array<{ model: string; authorization: string | undefined }> = [];
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()); calls.push({ model: body.model, authorization: req.headers.authorization });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/embeddings') {
        const inputs = Array.isArray(body.input) ? body.input : [body.input];
        res.end(JSON.stringify({ data: inputs.map((_x: unknown, index: number) => ({ index, embedding: [0.4, 0.3, 0.2] })) }));
      } else res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ memory: [{ text: `提炼于模型 ${body.model}` }] }) } }] }));
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address(); if (!address || typeof address === 'string') throw new Error('Missing provider');
    const baseUrl = `http://127.0.0.1:${address.port}/v1`, logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await request(f.app).patch(path).set('Authorization', f.auth).send({ ...input, llm: { ...input.llm, baseUrl }, embedding: { ...input.embedding, baseUrl } }).expect(200);
      await f.add(f.ai.apiKey!, { infer: true }).expect(201).expect(({ body }) => expect(body.memories[0].memory).toContain('extract-test'));
      expect(calls).toContainEqual({ model: 'extract-test', authorization: 'Bearer private-extraction-test' });
      await request(f.app).patch(path).set('Authorization', f.auth).send({ llm: { model: 'extract-new', apiKey: 'rotated-extract-key' }, embedding: { apiKey: 'rotated-embedding-key' } }).expect(200);
      calls.length = 0;
      await f.add(f.ai.apiKey!, { infer: true }).expect(201).expect(({ body }) => expect(body.memories[0].memory).toContain('extract-new'));
      expect(calls).toContainEqual({ model: 'extract-new', authorization: 'Bearer rotated-extract-key' });
      expect(calls).toContainEqual({ model: 'embed-test', authorization: 'Bearer rotated-embedding-key' });
      await request(f.app).patch(path).set('Authorization', f.auth).send({ embedding: { model: 'different-model' } }).expect(409);
      expect((await request(f.app).get('/api/memory/memories').set('x-api-key', f.ai.apiKey!).expect(200)).body.memories).toHaveLength(2);
    } finally { logs.mockRestore(); await new Promise<void>(resolve => provider.close(() => resolve())); }
  }, 15000);
});

describe('independent memory spaces and API keys', () => {
  it('creates no default memory data, isolates AI spaces and separates shared keys from account authentication', async () => {
    const f = fixture(); expect(f.memoryStore.list()).toEqual([]);
    const a = await f.add(f.ai.apiKey!, { metadata: { action: 'inventory', nested: { user_id: 'other-space' } } }).expect(201);
    const space = await request(f.app).get('/api/memory/space').set('x-api-key', f.ai.apiKey!).expect(200);
    expect(space.body.space).toMatchObject({ kind: 'AI', ownerId: f.ai.account.id, projectId: f.project.id });
    expect((await request(f.app).get('/api/memory/memories').set('x-api-key', f.peer.apiKey!).expect(200)).body.memories).toEqual([]);
    for (const method of ['get', 'patch', 'delete'] as const) {
      const r = request(f.app)[method](`/api/memory/memories/${a.body.memories[0].id}`).set('x-api-key', f.peer.apiKey!);
      await (method === 'patch' ? r.send({ text: '篡改' }) : r).expect(404);
    }
    const shared = await f.createShared().expect(201), key = shared.body.apiKey;
    const first = await f.add(key).expect(201);
    expect((await request(f.app).get('/api/memory/memories').set('x-api-key', key).expect(200)).body.memories[0].id).toBe(first.body.memories[0].id);
    await request(f.app).get('/api/ai/tickets').set('x-api-key', key).expect(401);
    const projectKey = f.store.createProjectAccessKey(f.project.id, '项目接入').apiKey;
    await request(f.app).get('/api/memory/space').set('x-api-key', projectKey).expect(401);
    await request(f.app).get('/api/admin/memory/spaces').set('x-api-key', key).expect(401);
    expect(f.store.listTickets({})).toEqual([]);
  });

  it('supports CRUD, semantic search, pagination and arbitrary metadata without accepting raw scope filters', async () => {
    const f = fixture(), key = f.ai.apiKey!;
    const metadata = JSON.parse('{"user_id":"override","__proto__":{"custom":true},"runId":"business-run"}');
    const created = await f.add(key, { metadata }).expect(201), id = created.body.memories[0].id;
    expect((await request(f.app).get(`/api/memory/memories/${id}`).set('x-api-key', key).expect(200)).body.memory.metadata).toEqual(metadata);
    await request(f.app).patch(`/api/memory/memories/${id}`).set('x-api-key', key).send({ text: '库存规则已修订' }).expect(200);
    const found = await request(f.app).post('/api/memory/memories/search').set('x-api-key', key).send({ query: '修订', limit: 5 }).expect(200);
    expect(found.body.memories[0].id).toBe(id);
    await f.add(key).expect(201);
    const page = await request(f.app).get('/api/memory/memories?page=1&pageSize=1').set('x-api-key', key).expect(200);
    expect(page.body.pagination).toEqual({ page: 1, pageSize: 1, hasMore: true });
    expect((await request(f.app).get('/api/memory/memories?page=2&pageSize=1').set('x-api-key', key).expect(200)).body.pagination.hasMore).toBe(false);
    await f.add(key, { userId: 'other' }).expect(400);
    await request(f.app).get('/api/memory/memories?filters[user_id]=other').set('x-api-key', key).expect(400);
    await request(f.app).post('/api/memory/memories/search').set('x-api-key', key).send({ query: '库存', filters: { OR: [{}] } }).expect(400);
    await f.add(key, { metadata: { value: '中'.repeat(6000) } }).expect(400);
    await request(f.app).delete(`/api/memory/memories/${id}`).set('x-api-key', key).expect(204);
    await request(f.app).get(`/api/memory/memories/${id}`).set('x-api-key', key).expect(404);
  });

  it('rotates, reveals, revokes and regenerates a generic key while preserving its space and memories', async () => {
    const f = fixture(), created = await f.createShared().expect(201), s = created.body.space, old = created.body.apiKey;
    const memory = (await f.add(old).expect(201)).body.memories[0];
    const base = `/api/admin/memory/spaces/${s.id}/key`;
    expect((await request(f.app).get(base).set('Authorization', f.auth).expect(200)).body.apiKey).toBe(old);
    const next = (await request(f.app).post(`${base}/reset`).set('Authorization', f.auth).expect(200)).body;
    expect(next.space.id).toBe(s.id); await f.add(old).expect(401);
    expect((await request(f.app).get(`/api/memory/memories/${memory.id}`).set('x-api-key', next.apiKey).expect(200)).body.memory.id).toBe(memory.id);
    await request(f.app).delete(base).set('Authorization', f.auth).expect(204);
    await f.add(next.apiKey).expect(401);
    await request(f.app).get(base).set('Authorization', f.auth).expect(404);
    expect(f.engine.records(s.id).size).toBe(1);
    expect(f.memoryStore.list().find(item => item.id === s.id)?.hasKey).toBe(false);
    const renewed = await request(f.app).post(`${base}/reset`).set('Authorization', f.auth).expect(200);
    expect((await request(f.app).get('/api/memory/space').set('x-api-key', renewed.body.apiKey).expect(200)).body.space.id).toBe(s.id);
    const rows = JSON.stringify(f.memoryStore.db.prepare('SELECT * FROM memory_spaces').all());
    expect(rows).not.toContain(renewed.body.apiKey);
  });

  it('preserves AI space on key reset and checks account/project/role and space status on every request', async () => {
    const f = fixture(); await f.add(f.ai.apiKey!).expect(201);
    const id = f.memoryStore.list()[0]!.id;
    const key = f.store.resetRobotApiKey(f.ai.account.id, f.project.id)!;
    await f.add(f.ai.apiKey!).expect(401); await f.add(key).expect(201);
    expect(f.memoryStore.list()).toHaveLength(1);
    const role = f.store.roles.create({ name: '只读记忆', roleType: 'AI', permissions: ['memory.read'] });
    f.store.updateAccount(f.ai.account.id, f.project.id, { roleId: role.id });
    await f.add(key).expect(403);
    await request(f.app).get('/api/memory/memories').set('x-api-key', key).expect(200);
    f.store.roles.update(role.id, { permissions: [] });
    await request(f.app).get('/api/memory/memories').set('x-api-key', key).expect(403);
    f.store.roles.update(role.id, { permissions: allPermissions('AI') });
    f.memoryStore.update(id, { status: 'DISABLED' }); await f.add(key).expect(403);
    f.memoryStore.update(id, { status: 'ACTIVE' });
    f.store.updateAccount(f.ai.account.id, f.project.id, { status: 'DISABLED' }); await f.add(key).expect(401);
    f.store.updateAccount(f.ai.account.id, f.project.id, { status: 'ACTIVE' });
    f.store.updateProject(f.project.id, { status: 'DISABLED' }); await f.add(key).expect(401);
  });

  it('rejects disabled shared spaces and revalidates revoked keys after queued work', async () => {
    const f = fixture(), shared = (await f.createShared().expect(201)).body;
    f.memoryStore.update(shared.space.id, { status: 'DISABLED' });
    await f.add(shared.apiKey).expect(403).expect(({ body }) => expect(body.code).toBe('MEMORY_SPACE_DISABLED'));
    f.memoryStore.update(shared.space.id, { status: 'ACTIVE' });
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const original = f.engine.add.bind(f.engine);
    const add = vi.spyOn(f.engine, 'add').mockImplementation(async (...args) => { await held; return original(...args); });
    const lookup = vi.spyOn(f.memoryStore, 'byKey');
    const first = f.add(shared.apiKey).then(result => result);
    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    const second = f.add(shared.apiKey).then(result => result);
    await vi.waitFor(() => expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(3));
    await request(f.app).delete(`/api/admin/memory/spaces/${shared.space.id}/key`).set('Authorization', f.auth).expect(204);
    release();
    expect((await first).status).toBe(201); expect((await second).status).toBe(401);
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('bounds each space queue without losing accepted requests', async () => {
    const f = fixture(), shared = (await f.createShared().expect(201)).body;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const original = f.engine.add.bind(f.engine);
    vi.spyOn(f.engine, 'add').mockImplementation(async (...args) => { await held; return original(...args); });
    const lookup = vi.spyOn(f.memoryStore, 'byKey');
    const pending = Array.from({ length: 16 }, () => f.add(shared.apiKey).then(result => result));
    await vi.waitFor(() => expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(17));
    await f.add(shared.apiKey).expect(429).expect(({ body }) => expect(body.code).toBe('MEMORY_BUSY'));
    release();
    expect((await Promise.all(pending)).map(result => result.status)).toEqual(Array(16).fill(201));
    expect(f.engine.records(shared.space.id).size).toBe(16);
  });

  it('keeps admin operations separate, gates disabled/unconfigured engines and does not leak provider errors', async () => {
    const f = fixture(true);
    await request(f.app).post('/api/memory/memories').set('Content-Type', 'application/json').send('{invalid').expect(400).expect(({ body }) => expect(body.code).toBe('INVALID_JSON'));
    await request(f.app).post('/api/memory/memories').set('Content-Type', 'application/json').send(JSON.stringify({ text: 'a'.repeat(1100000) })).expect(413).expect(({ body }) => expect(body.code).toBe('BODY_TOO_LARGE'));
    await f.add(f.ai.apiKey!).expect(503).expect(({ body }) => expect(body.code).toBe('MEMORY_NOT_CONFIGURED'));
    const shared = await f.createShared().expect(201);
    const memberAuth = `Bearer ${f.store.createSession(f.member.account.id).token}`;
    await request(f.app).get('/api/admin/memory/spaces').set('Authorization', memberAuth).expect(403);
    expect((await request(f.app).get('/api/admin/memory/spaces').set('Authorization', f.auth).expect(200)).text).not.toContain(shared.body.apiKey);
    vi.stubEnv('MEMORY_ENABLED', 'false'); await f.add(shared.body.apiKey).expect(503).expect(({ body }) => expect(body.code).toBe('MEMORY_DISABLED'));
    await request(f.app).get('/api/health').expect(200);
    const other = fixture(); other.engine.add = async () => { throw new Error('private-provider-api-key'); };
    const error = await other.add(other.ai.apiKey!).expect(502); expect(error.text).not.toContain('private-provider-api-key');
  });

  it('authenticates standalone AI introspection without exposing credentials or accepting untrusted identities', async () => {
    const f = fixture(); const path = '/api/internal/memory/identity';
    await request(f.app).post(path).send({ apiKey: f.ai.apiKey }).expect(401);
    vi.stubEnv('MEMORY_AI_AUTH_TOKEN', 'private-connection-secret');
    await request(f.app).post(path).set('Authorization', 'Bearer wrong-secret').send({ apiKey: f.ai.apiKey }).expect(401);
    const response = await request(f.app).post(path).set('Authorization', 'Bearer private-connection-secret').send({ apiKey: f.ai.apiKey }).expect(200);
    expect(response.body.identity).toMatchObject({ accountId: f.ai.account.id, projectId: f.project.id });
    expect(response.text).not.toContain(f.ai.apiKey!);
    await request(f.app).post(path).set('Authorization', 'Bearer private-connection-secret').send({ apiKey: 'bad' }).expect(401);
  });

  it('keeps shared-space keys and AI namespace identities after closing and reopening the memory store', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-migration-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'spaces.sqlite'), s = new MemoryStore(path);
    const identity = { accountId: randomUUID(), projectId: randomUUID(), displayName: '持久 AI', permissions: [] };
    const ai = s.ai(identity), shared = s.shared('持久共享'); s.db.close();
    const next = new MemoryStore(path);
    expect(next.ai(identity).id).toBe(ai.id); expect(next.byKey(shared.apiKey)?.id).toBe(shared.space.id);
    next.revoke(shared.space.id); next.db.close();
    const last = new MemoryStore(path); expect(last.byKey(shared.apiKey)).toBeNull(); expect(last.list()).toHaveLength(2); last.db.close();
  });

  it('migrates full AI roles once, preserves restricted roles and does not restore later revoked memory permissions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'memory-role-upgrade-')); cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'business.sqlite'), s = new Store(path);
    const full = s.roles.list('AI')[0]!;
    s.roles.update(full.id, { permissions: allPermissions('AI').filter(key => !key.startsWith('memory.')) });
    const restricted = s.roles.create({ name: '受限 AI', roleType: 'AI', permissions: ['ai.read'] });
    s.db.prepare("DELETE FROM permission_migrations WHERE name='memory-permissions-v1'").run(); s.db.close();
    const upgraded = new Store(path);
    expect(upgraded.roles.get(full.id)?.permissions).toContain('memory.write');
    expect(upgraded.roles.get(restricted.id)?.permissions).toEqual(['ai.read']);
    upgraded.roles.update(full.id, { permissions: ['memory.read'] }); upgraded.db.close();
    const restarted = new Store(path);
    expect(restarted.roles.get(full.id)?.permissions).toEqual(['memory.read']); restarted.db.close();
  });
});
