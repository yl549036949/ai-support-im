import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Mem0Engine } from './engine.js';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('real Mem0 OSS integration', () => {
  it('adds Qwen retrieval instructions only at search time and preserves original documents and scope', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'qwen-mem0-')), inputs: unknown[] = [];
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()); inputs.push(body.input);
      res.setHeader('Content-Type', 'application/json');
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      res.end(JSON.stringify({ data: texts.map((_text: unknown, index: number) => ({ index, embedding: [0.4, 0.3, 0.2] })) }));
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const address = provider.address(); if (!address || typeof address === 'string') throw new Error('Missing provider');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const engine = new Mem0Engine(dir, () => ({ enabled: true,
        llm: { model: 'unused-extraction', baseUrl: '', apiKey: 'fake-key' },
        embedding: { provider: 'siliconflow', model: 'Qwen/Qwen3-Embedding-8B', baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'fake-vector-key', dimensions: 3 } }));
      const [memory] = await engine.add('owner', { messages: [{ role: 'user', content: '用户偏好中文沟通。' }], infer: false });
      expect(inputs).toContain('用户偏好中文沟通。');
      expect(inputs).not.toContain(expect.stringContaining('Instruct:'));
      const found = await engine.search('owner', '用户偏好哪种语言？', 5);
      expect(found[0]?.id).toBe(memory!.id);
      expect(inputs).toContain('Instruct: Given a search query, retrieve relevant personal or business memories that answer the query\nQuery: 用户偏好哪种语言？');
      expect((await engine.get('owner', memory!.id)).memory).toBe('用户偏好中文沟通。');
      expect(await engine.search('another-owner', '用户偏好哪种语言？', 5)).toEqual([]);
    } finally { logs.mockRestore(); await new Promise<void>(resolve => provider.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
  }, 15000);

  it('persists inferred and raw memories and keeps scope/metadata private through search, update and delete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'real-mem0-'));
    let embeddingCalls = 0, llmCalls = 0;
    const provider = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/embeddings') {
        embeddingCalls++;
        const inputs = Array.isArray(body.input) ? body.input : [body.input];
        res.end(JSON.stringify({ object: 'list', model: 'test-embedding', data: inputs.map((_s: string, index: number) => ({ object: 'embedding', index, embedding: [0.4, 0.3, 0.2] })), usage: { prompt_tokens: 1, total_tokens: 1 } }));
      } else if (req.url === '/v1/chat/completions') {
        llmCalls++;
        res.end(JSON.stringify({ id: 'test-completion', object: 'chat.completion', created: 1, model: 'test-llm',
          choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ memory: [{ text: '仓库出入库记录需要复核。' }] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
      } else { res.statusCode = 404; res.end('{}'); }
    });
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve));
    const addr = provider.address(); if (!addr || typeof addr === 'string') throw new Error('Missing test provider address');
    for (const [key, value] of Object.entries({ MEMORY_LLM_MODEL: 'test-llm', MEMORY_EMBEDDING_MODEL: 'test-embedding', MEMORY_LLM_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, MEMORY_EMBEDDING_BASE_URL: `http://127.0.0.1:${addr.port}/v1`, MEMORY_EMBEDDING_DIMENSIONS: '3', MEM0_TELEMETRY: 'false' })) vi.stubEnv(key, value);
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const engine = new Mem0Engine(dir), a = 'space-a', b = 'space-b';
      const metadata = JSON.parse('{"user_id":"space-b","agentId":"spoof","nested":{"items":[1,true,null],"__proto__":{"x":1}}}');
      const raw = await engine.add(a, { messages: [{ role: 'user', content: '库存需要复核。' }], infer: false, metadata });
      expect(raw).toHaveLength(1); expect(raw[0]?.metadata).toEqual(metadata);
      expect(await engine.list(b, 20)).toEqual([]);
      await expect(engine.get(b, raw[0]!.id)).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' });
      const reopened = new Mem0Engine(dir);
      expect((await reopened.get(a, raw[0]!.id)).metadata).toEqual(metadata);
      const inferred = await reopened.add(a, { messages: [{ role: 'user', content: '仓库出入库都要核对' }], infer: true, metadata: { source: 'business' } });
      expect(inferred[0]?.memory).toBe('仓库出入库记录需要复核。');
      expect(inferred[0]?.metadata).toEqual({ source: 'business' });
      const search = await reopened.search(a, '库存复核', 5);
      expect(search.some(item => item.id === raw[0]!.id)).toBe(true);
      expect(await reopened.search(b, '库存复核', 5)).toEqual([]);
      const updated = await reopened.update(a, raw[0]!.id, '库存复核已完成。');
      expect(updated.memory).toBe('库存复核已完成。'); expect(updated.metadata).toEqual(metadata);
      await expect(reopened.update(b, raw[0]!.id, '越权')).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' });
      await expect(reopened.delete(b, raw[0]!.id)).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' });
      await reopened.delete(a, raw[0]!.id);
      await expect(reopened.get(a, raw[0]!.id)).rejects.toMatchObject({ code: 'MEMORY_NOT_FOUND' });
      expect(llmCalls).toBeGreaterThan(0); expect(embeddingCalls).toBeGreaterThan(0);
      expect((await new Mem0Engine(dir).list(a, 20)).some(item => item.id === raw[0]!.id)).toBe(false);
    } finally { logs.mockRestore(); await new Promise<void>(resolve => provider.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
  }, 20000);
});
