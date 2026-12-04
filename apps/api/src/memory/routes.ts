import type { Express, Request, RequestHandler } from 'express';
import { z, ZodError } from 'zod';
import { timingSafeEqual } from 'node:crypto';
import { metadataSchema } from '../metadata.js';
import { hashToken } from '../security.js';
import { Mem0Engine, memoryConfiguration, type MemoryEngine } from './engine.js';
import { MemoryStore, MemoryError, type AiMemoryIdentity, type MemorySpace } from './store.js';
import { MemorySettings, memorySettingsSchema } from './config.js';
import { llmProviders, embeddingProviders } from './providers.js';

export const memoryNameSchema = z.string().trim().min(1).max(100);
const pageSchema = z.object({ page: z.coerce.number().int().min(1).max(200).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const addSchema = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(10000).refine(value => Boolean(value.trim()), '消息内容不能为空白') }).strict()).min(1).max(30),
  infer: z.boolean().default(true), metadata: metadataSchema }).strict().refine(value => value.messages.reduce((n, m) => n + Buffer.byteLength(m.content), 0) <= 100000, '消息内容总量不能超过 100000 字节');
export function secretMatches(value: string | undefined, secret: string | undefined): boolean {
  return Boolean(value && secret && timingSafeEqual(Buffer.from(hashToken(value)), Buffer.from(hashToken(secret))));
}
export type AiKeyResolver = (key: string) => Promise<AiMemoryIdentity | null> | AiMemoryIdentity | null;

export function registerMemoryRoutes(app: Express, options: {
  requireAdmin: RequestHandler; resolveAi?: AiKeyResolver; directory: string;
  store?: MemoryStore; engine?: MemoryEngine;
}) {
  let store = options.store;
  const storage = () => store ??= new MemoryStore(`${options.directory}/spaces.sqlite`);
  const settings = new MemorySettings(storage, options.directory);
  const engine = options.engine ?? new Mem0Engine(options.directory, () => settings.models());
  let activeOperations = 0;
  const queues = new Map<string, Promise<unknown>>();
  const queued = new Map<string, number>();
  async function exclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const count = queued.get(id) ?? 0;
    if (count >= 16) throw new MemoryError(429, 'MEMORY_BUSY', '此空间请求过多，请稍后重试');
    queued.set(id, count + 1);
    const previous = queues.get(id) ?? Promise.resolve();
    const result = previous.catch(() => {}).then(fn); queues.set(id, result);
    try { return await result; } finally {
      const remaining = (queued.get(id) ?? 1) - 1;
      if (remaining) queued.set(id, remaining); else queued.delete(id);
      if (queues.get(id) === result) queues.delete(id);
    }
  }
  const configuration = () => { const s = settings.models(); return { enabled: s.enabled, ...memoryConfiguration(s) }; };
  async function identity(req: Request, write = false): Promise<MemorySpace> {
    if (!configuration().enabled) throw new MemoryError(503, 'MEMORY_DISABLED', '记忆服务未启用');
    const key = req.header('x-api-key');
    if (!key || key.length > 256) throw new MemoryError(401, 'INVALID_MEMORY_API_KEY', '记忆 API Key 无效');
    const common = storage().byKey(key);
    if (common) {
      if (common.status !== 'ACTIVE') throw new MemoryError(403, 'MEMORY_SPACE_DISABLED', '此记忆空间已停用');
      return common;
    }
    const ai = await options.resolveAi?.(key);
    if (!ai) throw new MemoryError(401, 'INVALID_MEMORY_API_KEY', '记忆 API Key 无效或已停用');
    if (!ai.permissions.includes(write ? 'memory.write' : 'memory.read')) throw new MemoryError(403, 'PERMISSION_DENIED', '当前 AI 角色没有此记忆操作权限');
    const space = storage().ai(ai);
    if (space.status !== 'ACTIVE') throw new MemoryError(403, 'MEMORY_SPACE_DISABLED', '此记忆空间已停用');
    return space;
  }
  function route(method: 'get' | 'post' | 'patch' | 'delete', path: string, admin: boolean,
    fn: (req: Request) => Promise<unknown> | unknown, status = 200) {
    const handler: RequestHandler = async (req, res, next) => {
      try { const value = await fn(req); if (status === 204) res.status(204).end(); else res.status(status).json(value); }
      catch (error) { next(error); }
    };
    app[method](path, ...(admin ? [options.requireAdmin] : []), handler);
  }
  // Listing and key management work before model configuration is supplied.
  route('get', '/api/admin/memory/status', true, () => ({ configuration: configuration() }));
  app.use('/api/admin/memory/settings', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  route('get', '/api/admin/memory/settings', true, () => ({ settings: settings.view(), providers: llmProviders, embeddingProviders }));
  route('patch', '/api/admin/memory/settings', true, req => {
    if (activeOperations) throw new MemoryError(409, 'MEMORY_CONFIG_BUSY', '记忆服务正在处理请求，请稍后保存配置');
    return { settings: settings.save(memorySettingsSchema.parse(req.body)) };
  });
  route('get', '/api/admin/memory/spaces', true, () => ({ spaces: storage().list() }));
  route('post', '/api/admin/memory/spaces', true, req => storage().shared(z.object({ name: memoryNameSchema }).strict().parse(req.body).name), 201);
  route('patch', '/api/admin/memory/spaces/:spaceId', true, req => {
    const input = z.object({ name: memoryNameSchema.optional(), status: z.enum(['ACTIVE', 'DISABLED']).optional() }).strict().refine(v => Object.keys(v).length > 0).parse(req.body);
    return { space: storage().update(String(req.params.spaceId), input) };
  });
  route('get', '/api/admin/memory/spaces/:spaceId/key', true, req => ({ apiKey: storage().key(String(req.params.spaceId)) }));
  route('post', '/api/admin/memory/spaces/:spaceId/key/reset', true, req => storage().rotate(String(req.params.spaceId)));
  route('delete', '/api/admin/memory/spaces/:spaceId/key', true, req => storage().revoke(String(req.params.spaceId)), 204);
  route('get', '/api/memory/space', false, async req => ({ space: await identity(req), configuration: configuration() }));

  async function operate(req: Request, admin: boolean, write: boolean, fn: (space: MemorySpace) => Promise<unknown>) {
    const space = admin ? storage().get(String(req.params.spaceId)) : await identity(req, write);
    return exclusive(space.id, async () => {
      if (!admin && (await identity(req, write)).id !== space.id) throw new MemoryError(401, 'INVALID_MEMORY_API_KEY', '记忆 API Key 已变更');
      if (!admin && storage().get(space.id).status !== 'ACTIVE') throw new MemoryError(403, 'MEMORY_SPACE_DISABLED', '此记忆空间已停用');
      activeOperations++;
      try { settings.prepare(); return await fn(space); }
      catch (error) {
        if (error instanceof MemoryError || error instanceof ZodError) throw error;
        // Provider errors may include Authorization headers, input text or keys.
        throw new MemoryError(502, 'MEMORY_PROVIDER_ERROR', '记忆处理失败，请检查服务端模型配置后重试');
      }
      finally { activeOperations--; }
    });
  }
  for (const admin of [false, true]) {
    const base = admin ? '/api/admin/memory/spaces/:spaceId/memories' : '/api/memory/memories';
    route('post', base, admin, req => operate(req, admin, true, async s => ({ memories: await engine.add(s.id, addSchema.parse(req.body)) })), 201);
    route('get', base, admin, req => operate(req, admin, false, async s => {
      const { page, pageSize } = pageSchema.parse(req.query);
      const prefix = await engine.list(s.id, page * pageSize + 1);
      return { memories: prefix.slice((page - 1) * pageSize, page * pageSize), pagination: { page, pageSize, hasMore: prefix.length > page * pageSize } };
    }));
    route('post', `${base}/search`, admin, req => operate(req, admin, false, async s => {
      const input = z.object({ query: z.string().trim().min(1).max(2000), limit: z.number().int().min(1).max(50).default(5) }).strict().parse(req.body);
      return { memories: await engine.search(s.id, input.query, input.limit) };
    }));
    route('get', `${base}/:memoryId`, admin, req => operate(req, admin, false, async s => ({ memory: await engine.get(s.id, z.string().uuid().parse(req.params.memoryId)) })));
    route('patch', `${base}/:memoryId`, admin, req => operate(req, admin, true, async s => {
      const input = z.object({ text: z.string().trim().min(1).max(10000) }).strict().parse(req.body);
      return { memory: await engine.update(s.id, z.string().uuid().parse(req.params.memoryId), input.text) };
    }));
    route('delete', `${base}/:memoryId`, admin, req => operate(req, admin, true, async s => engine.delete(s.id, z.string().uuid().parse(req.params.memoryId))), 204);
  }
  return { close: () => { if (store?.db.isOpen) store.db.close(); } };
}

export function memoryErrorHandler(error: unknown, _req: Request, res: Parameters<RequestHandler>[1], next: Parameters<RequestHandler>[2]) {
  if (error instanceof MemoryError) { res.status(error.status).json({ code: error.code, message: error.message }); return; }
  if (error instanceof ZodError) { res.status(400).json({ code: 'VALIDATION_ERROR', message: error.issues[0]?.message ?? '参数错误' }); return; }
  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.too.large') { res.status(413).json({ code: 'BODY_TOO_LARGE', message: '请求内容过大' }); return; }
  if (type === 'entity.parse.failed') { res.status(400).json({ code: 'INVALID_JSON', message: '请求体必须是有效 JSON' }); return; }
  next(error);
}
