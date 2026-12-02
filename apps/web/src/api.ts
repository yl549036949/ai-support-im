import type { Account } from './types';

const TOKEN_KEY = 'ai-support-token';
export const auth = {
  token: () => localStorage.getItem(TOKEN_KEY),
  save: (token: string) => localStorage.setItem(TOKEN_KEY, token),
  clear: () => localStorage.removeItem(TOKEN_KEY),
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
