import { z } from 'zod';
import { MemoryError } from './store.js';
import type { AiKeyResolver } from './routes.js';

export function remoteAiResolver(fetchImpl: typeof fetch = fetch): AiKeyResolver {
  return async key => {
    const base = process.env.MEMORY_AI_AUTH_URL, token = process.env.MEMORY_AI_AUTH_TOKEN;
    if (!base || !token) return null;
    let url: URL;
    try { url = new URL(base); } catch { throw new MemoryError(503, 'MEMORY_AUTH_UNAVAILABLE', 'AI 鉴权连接地址无效'); }
    if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new MemoryError(503, 'MEMORY_AUTH_UNAVAILABLE', 'AI 鉴权连接须使用 HTTPS 或回环地址');
    }
    try {
      const response = await fetchImpl(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey: key }) });
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok) throw new Error('Authentication service unavailable');
      const result = z.object({ identity: z.object({ accountId: z.string().uuid(), projectId: z.string().uuid(), displayName: z.string(), permissions: z.array(z.string()) }) }).parse(await response.json());
      return result.identity;
    } catch { throw new MemoryError(503, 'MEMORY_AUTH_UNAVAILABLE', 'AI 鉴权服务暂不可用'); }
  };
}
