import type { Account } from './types';

const TOKEN_KEY = 'blank-desk-token';
// Preserve valid browser sessions when upgrading an existing installation.
const LEGACY_TOKEN_KEY = 'ai-support-token';
export const auth = {
  token: () => {
    const current = localStorage.getItem(TOKEN_KEY);
    if (current) return current;
    const previous = localStorage.getItem(LEGACY_TOKEN_KEY);
    if (previous) { localStorage.setItem(TOKEN_KEY, previous); localStorage.removeItem(LEGACY_TOKEN_KEY); }
    return previous;
  },
  save: (token: string) => { localStorage.setItem(TOKEN_KEY, token); localStorage.removeItem(LEGACY_TOKEN_KEY); },
  clear: () => { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(LEGACY_TOKEN_KEY); },
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = auth.token();
  const response = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const body = await response.json().catch(() => ({})) as { message?: string; code?: string };
  if (!response.ok) throw new ApiError(response.status, body.code ?? 'REQUEST_FAILED', body.message ?? '请求失败');
  return body as T;
}

export async function login(username: string, password: string): Promise<Account | { requiresTotp: true; challengeToken: string }> {
  const result = await api<{ token: string; account: Account } | { requiresTotp: true; challengeToken: string }>('/api/auth/login', {
    method: 'POST', body: JSON.stringify({ username, password }),
  });
  if ('requiresTotp' in result) return result;
  auth.save(result.token);
  return result.account;
}
