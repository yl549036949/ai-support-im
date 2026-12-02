import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from './db.js';
import { OpenImGateway } from './openim.js';

afterEach(() => vi.unstubAllGlobals());
function administrator() {
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'test-admin', password: 'admin-password' });
  return store.getAccountByUsername('test-admin')!;
}
const result = (errCode: number, data?: object) => new Response(JSON.stringify({ errCode, data }), { status: 200 });

describe('administrator message identity', () => {
  it('registers once and reuses the administrator after service restarts', async () => {
    const account = administrator(); let exists = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/user/get_users_info')) return exists ? result(0, { usersInfo: [{ userID: account.openimUserId }] }) : result(1004);
      exists = true; return result(0, {});
    });
    vi.stubGlobal('fetch', fetchMock);
    await new OpenImGateway('https://im.example.test', 'test-token').registerUser(account);
    await new OpenImGateway('https://im.example.test', 'test-token').registerUser(account);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/user/user_register'))).toHaveLength(1);
  });

  it('tolerates another conversation registering the same administrator concurrently', async () => {
    const account = administrator(); let queryCount = 0;
    const fetchMock = vi.fn(async (url: string) => url.endsWith('/user/get_users_info')
      ? result(0, { usersInfo: ++queryCount === 1 ? [] : [{ userID: account.openimUserId }] }) : result(1003));
    vi.stubGlobal('fetch', fetchMock);
    await expect(new OpenImGateway('https://im.example.test', 'test-token').registerUser(account)).resolves.toBeUndefined();
    expect(queryCount).toBe(2);
  });

  it('does not hide upstream authorization errors', async () => {
    const fetchMock = vi.fn(async () => result(1002)); vi.stubGlobal('fetch', fetchMock);
    await expect(new OpenImGateway('https://im.example.test', 'invalid-token').registerUser(administrator())).rejects.toThrow('1002');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps ordinary account registration unchanged', async () => {
    const fetchMock = vi.fn(async (_url: string) => result(0, {})); vi.stubGlobal('fetch', fetchMock);
    const account = { ...administrator(), role: 'AGENT' as const };
    await new OpenImGateway('https://im.example.test', 'test-token').registerUser(account);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/user/user_register');
  });
});
