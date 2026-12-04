import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { Mem0Engine } from './engine.js';
import { EmbeddingModel } from './embeddings.js';

afterEach(() => vi.restoreAllMocks());
describe('embedding upstream validation', () => {
  it('does not turn a post-extraction embedding failure into a successful empty result', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'failed-extraction-vector-'));
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.endsWith('/chat/completions')) {
        const empty = body.messages.some((m: { content: string }) => m.content.includes('NO_FACTS'));
        res.end(JSON.stringify({ choices: [{ message: { content: empty ? '{"memory":[]}' : '{"memory":[{"text":"unembeddable-fact"}]}' } }] })); return;
      }
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      res.end(JSON.stringify({ data: texts.map((text: string, index: number) => ({ index, embedding: text === 'unembeddable-fact' ? [0.3, null, 0.4] : [0.4, 0.3, 0.2] })) }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing server');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {}), errors = vi.spyOn(console, 'error').mockImplementation(() => {}), warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    const engine = new Mem0Engine(directory, () => ({ enabled: true, llm: { model: 'test', apiKey: 'fake', baseUrl }, embedding: { model: 'test', apiKey: 'fake', baseUrl, dimensions: 3 } }));
    try {
      const results = await Promise.allSettled([
        engine.add('owner', { messages: [{ role: 'user', content: 'test fact' }], infer: true }),
        engine.add('unrelated-owner', { messages: [{ role: 'user', content: 'NO_FACTS' }], infer: true }),
      ]);
      expect(results[0]).toMatchObject({ status: 'rejected', reason: { code: 'MEMORY_PROVIDER_ERROR' } });
      expect(results[1]).toEqual({ status: 'fulfilled', value: [] });
      expect(await engine.list('owner', 20)).toEqual([]);
    } finally { logs.mockRestore(); errors.mockRestore(); warnings.mockRestore(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); }
  });

  it('accepts a successful individual fallback after a malformed batch without retaining a stale failure', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'embedding-recovery-')); let batchFailed = false;
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()); res.setHeader('Content-Type', 'application/json');
      if (req.url?.endsWith('/chat/completions')) {
        res.end(JSON.stringify({ choices: [{ message: { content: '{"memory":[{"text":"first recovered fact"},{"text":"second recovered fact"}]}' } }] })); return;
      }
      if (Array.isArray(body.input) && body.input.length === 2 && !batchFailed) {
        batchFailed = true; res.end(JSON.stringify({ data: [{ index: 0, embedding: [0.4, 0.3, 0.2] }] })); return;
      }
      const texts = Array.isArray(body.input) ? body.input : [body.input];
      res.end(JSON.stringify({ data: texts.map((_text: string, index: number) => ({ index, embedding: [0.4, 0.3, 0.2] })) }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing server');
    const baseUrl = `http://127.0.0.1:${address.port}/v1`, logs = vi.spyOn(console, 'log').mockImplementation(() => {}), errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const engine = new Mem0Engine(directory, () => ({ enabled: true, llm: { model: 'test', apiKey: 'fake', baseUrl }, embedding: { model: 'test', apiKey: 'fake', baseUrl, dimensions: 3 } }));
    try {
      expect(await engine.add('owner', { messages: [{ role: 'user', content: 'two facts' }], infer: true })).toHaveLength(2);
      expect(batchFailed).toBe(true); expect(await engine.list('owner', 20)).toHaveLength(2);
    } finally { logs.mockRestore(); errors.mockRestore(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); }
  });

  it('orders valid batch results by index and never exposes upstream error details', async () => {
    const call = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ data: [{ index: 1, embedding: [0.3, 0.4] }, { index: 0, embedding: [0.5, 0.6] }] }))
      .mockResolvedValueOnce(Response.json({ error: 'private-upstream-key' }, { status: 401 }));
    const model = new EmbeddingModel({ model: 'test', apiKey: 'private-model-key', baseUrl: 'http://127.0.0.1/v1', dimensions: 2 }, undefined, call);
    expect(await model.embedDocuments(['first', 'second'])).toEqual([[0.5, 0.6], [0.3, 0.4]]);
    await expect(model.embedQuery('x')).rejects.toMatchObject({ code: 'MEMORY_PROVIDER_ERROR', message: expect.not.stringContaining('private-upstream-key') });
    expect(call.mock.calls[0]?.[1]?.redirect).toBe('error');
  });

  it.each([
    [{ index: 0, embedding: [0.4, 0.3] }],
    [{ index: 0, embedding: [0.4, 0.3] }, { index: 0, embedding: [0.2, 0.5] }],
    [{ index: 0, embedding: [0.4, 0.3] }, { index: 1, embedding: [0.2, 1e100] }],
    [{ index: 0, embedding: [0.4, 0.3] }, { index: 1, embedding: [1e-100, 1e-100] }],
  ])('rejects inconsistent batch counts, indexes or unrepresentable Float32 values', async (...data) => {
    const call = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data }));
    const model = new EmbeddingModel({ model: 'test', apiKey: 'fake', baseUrl: 'http://127.0.0.1/v1', dimensions: 2 }, undefined, call);
    await expect(model.embedDocuments(['first', 'second'])).rejects.toMatchObject({ code: 'MEMORY_PROVIDER_ERROR' });
  });

  it.each([
    { label: 'non-numeric coordinates', vector: [0.3, 'invalid', 0.4] },
    { label: 'null coordinates', vector: [0.3, null, 0.4] },
    { label: 'zero vector', vector: [0, 0, 0] },
    { label: 'wrong dimension', vector: [0.3, 0.4] },
    { label: 'empty vector', vector: [] },
  ])('rejects $label before persistence', async ({ vector }) => {
    const directory = mkdtempSync(join(tmpdir(), 'bad-embedding-'));
    const server = createServer((_req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: [{ index: 0, embedding: vector }] })); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing server');
    const logs = vi.spyOn(console, 'log').mockImplementation(() => {}), errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const engine = new Mem0Engine(directory, () => ({ enabled: true,
      llm: { model: 'test', apiKey: 'fake', baseUrl: '' },
      embedding: { model: 'test', apiKey: 'fake', baseUrl: `http://127.0.0.1:${address.port}/v1`, dimensions: 3 } }));
    try {
      await expect(engine.add('owner', { messages: [{ role: 'user', content: 'Do not persist invalid vectors' }], infer: false })).rejects.toThrow();
      expect(await engine.list('owner', 20)).toEqual([]);
    } finally { logs.mockRestore(); errors.mockRestore(); await new Promise<void>(resolve => server.close(() => resolve())); rmSync(directory, { recursive: true, force: true }); }
  });
});
