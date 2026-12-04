import { config } from 'dotenv';
import express from 'express';
import { registerMemoryRoutes, memoryErrorHandler, secretMatches } from './memory/routes.js';
import { MemoryError } from './memory/store.js';
import { remoteAiResolver } from './memory/ai-auth.js';

config({ path: ['.env', '../../.env'], quiet: true });
const adminKey = process.env.MEMORY_ADMIN_KEY;
if (!adminKey || adminKey.length < 24) throw new Error('独立记忆服务必须设置至少 24 字符的 MEMORY_ADMIN_KEY');
if (process.env.NODE_ENV === 'production' && !process.env.ACCOUNT_API_KEY_ENCRYPTION_KEY) throw new Error('独立记忆服务必须配置 ACCOUNT_API_KEY_ENCRYPTION_KEY');
const app = express(); app.disable('x-powered-by'); app.use(express.json({ limit: '256kb' }));
const memory = registerMemoryRoutes(app, {
  directory: process.env.MEMORY_DATA_PATH ?? './data/memory', resolveAi: remoteAiResolver(),
  requireAdmin: (req, _res, next) => secretMatches(req.header('Authorization')?.startsWith('Bearer ') ? req.header('Authorization')!.slice(7) : undefined, adminKey)
    ? next() : next(new MemoryError(401, 'UNAUTHORIZED', '记忆服务管理员密钥无效')),
});
app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'blank-desk-memory' }));
app.use(memoryErrorHandler);
app.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(500).json({ code: 'INTERNAL_ERROR', message: '记忆服务请求失败' }));
const port = Number(process.env.MEMORY_PORT ?? 4010);
const server = app.listen(port, process.env.MEMORY_HOST ?? '127.0.0.1', () => {
  const address = server.address(); console.log(`Blank Desk memory service listening on ${typeof address === 'object' ? address?.port : port}`);
});
function stop() { server.close(() => { memory.close(); process.exit(0); }); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
