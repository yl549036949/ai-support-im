import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { Store } from './db.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())); });
const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=';

function fixture() {
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'test-admin', password: 'admin-password' });
  const application = createApplication({ store, im: new MockImGateway() });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const project = store.createProject({ name: '开放账号项目', idleTimeoutMinutes: 20 });
  const key = store.createProjectAccessKey(project.id, '外部系统');
  const path = `/api/open/projects/${project.id}/accounts`;
  const create = (role: 'ROBOT' | 'AGENT', username = role.toLowerCase()) => request(application.app).post(path)
    .set('x-project-key', key.apiKey).send({ role, username, displayName: username, avatarUrl: avatar, ...(role === 'AGENT' ? { password: 'agent-password' } : {}) });
  return { ...application, project, key, path, create };
}

describe('unified project account open API', () => {
  it('creates AI and agent accounts using only the project key, with role-specific credentials', async () => {
    const { app, store, project, create, path, key } = fixture();
    const ai = await create('ROBOT').expect(201);
    const agent = await create('AGENT').expect(201);
    expect(ai.body.account).toMatchObject({ projectId: project.id, role: 'ROBOT', avatarUrl: avatar });
    expect(ai.body.apiKey).toMatch(/^ai_/);
    expect(agent.body.account).toMatchObject({ projectId: project.id, role: 'AGENT', avatarUrl: avatar });
    expect(agent.body.apiKey).toBeUndefined();
    for (const response of [ai, agent]) {
      for (const field of ['password', 'password_hash', 'api_key_hash', 'api_key_encrypted']) expect(response.body.account[field]).toBeUndefined();
    }
    expect(store.listWebhooks(project.id)).toEqual([]);
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.body.apiKey)
      .send({ title: '接入验证', content: '请人工确认' }).expect(201);
    const login = await request(app).post('/api/auth/login').send({ username: 'agent', password: 'agent-password' }).expect(200);
    expect(login.body.account.role).toBe('AGENT');
    await request(app).get('/api/tickets').set('Authorization', `Bearer ${login.body.token}`).expect(200);
    for (const id of [ai.body.account.id, agent.body.account.id]) {
      const account = await request(app).get(`${path}/${id}`).set('x-project-key', key.apiKey).expect(200);
      expect(account.body.account.id).toBe(id); expect(account.body.apiKey).toBeUndefined();
    }
  });

  it('lists both roles, filters by role, and excludes deleted accounts and other projects', async () => {
    const { app, store, project, create, path, key } = fixture();
    await create('ROBOT').expect(201);
    const agent = await create('AGENT').expect(201);
    const removed = await create('AGENT', 'removed-agent').expect(201);
    store.deleteAccount(removed.body.account.id, project.id);
    const other = store.createProject({ name: '另一个项目', idleTimeoutMinutes: 20 });
    store.createAccount({ projectId: other.id, username: 'outside-ai', displayName: '外部 AI', role: 'ROBOT' });
    const all = await request(app).get(path).set('x-project-key', key.apiKey).expect(200);
    expect(all.body.accounts.map((account: { role: string }) => account.role).sort()).toEqual(['AGENT', 'ROBOT']);
    for (const role of ['ROBOT', 'AGENT']) {
      const filtered = await request(app).get(path).query({ role }).set('x-project-key', key.apiKey).expect(200);
      expect(filtered.body.accounts).toHaveLength(1); expect(filtered.body.accounts[0].role).toBe(role);
    }
    await request(app).get(path).query({ role: 'ADMIN' }).set('x-project-key', key.apiKey).expect(400);
    expect(all.body.accounts.some((account: { id: string }) => account.id === agent.body.account.id)).toBe(true);
  });

  it('updates both roles and preserves immutable identities and unrelated credentials', async () => {
    const { app, store, create, path, key } = fixture();
    for (const role of ['ROBOT', 'AGENT'] as const) {
      const created = await create(role).expect(201);
      const id = created.body.account.id as string;
      const updated = await request(app).patch(`${path}/${id}`).set('x-project-key', key.apiKey)
        .send({ displayName: '新昵称', avatarUrl: null }).expect(200);
      expect(updated.body.account).toMatchObject({ id, username: role.toLowerCase(), role, displayName: '新昵称', avatarUrl: null });
      expect(updated.body.apiKey).toBeUndefined();
      for (const change of [{ username: 'changed' }, { role: role === 'ROBOT' ? 'AGENT' : 'ROBOT' }, { projectId: 'elsewhere' }, {}]) {
        await request(app).patch(`${path}/${id}`).set('x-project-key', key.apiKey).send(change).expect(400);
      }
      expect(store.getAccount(id)?.username).toBe(role.toLowerCase());
      if (role === 'ROBOT') {
        expect(store.robotByApiKey(created.body.apiKey)?.id).toBe(id);
        await request(app).patch(`${path}/${id}`).set('x-project-key', key.apiKey).send({ password: 'not-allowed' })
          .expect(400).expect(response => expect(response.body.code).toBe('ROBOT_PASSWORD_NOT_ALLOWED'));
      }
    }
  });

  it('revokes agent sessions after password reset and after disabling then reenabling the account', async () => {
    const { app, create, path, key } = fixture();
    const agent = await create('AGENT').expect(201);
    const first = await request(app).post('/api/auth/login').send({ username: 'agent', password: 'agent-password' }).expect(200);
    await request(app).patch(`${path}/${agent.body.account.id}`).set('x-project-key', key.apiKey).send({ password: 'new-password' }).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${first.body.token}`).expect(401);
    await request(app).post('/api/auth/login').send({ username: 'agent', password: 'agent-password' }).expect(401);
    const second = await request(app).post('/api/auth/login').send({ username: 'agent', password: 'new-password' }).expect(200);
    for (const status of ['DISABLED', 'ACTIVE']) {
      await request(app).patch(`${path}/${agent.body.account.id}`).set('x-project-key', key.apiKey).send({ status }).expect(200);
      await request(app).get('/api/auth/me').set('Authorization', `Bearer ${second.body.token}`).expect(401);
      if (status === 'DISABLED') await request(app).post('/api/auth/login').send({ username: 'agent', password: 'new-password' }).expect(401);
    }
    await request(app).post('/api/auth/login').send({ username: 'agent', password: 'new-password' }).expect(200);
  });

  it('enforces role, password, avatar, and global username validation without creating partial accounts', async () => {
    const { app, store, project, path, create, key } = fixture();
    const base = { username: 'invalid-account', displayName: '非法账号' };
    for (const body of [base, { ...base, role: 'ADMIN' }, { ...base, role: 'AGENT' },
      { ...base, role: 'AGENT', password: 'short' }, { ...base, role: 'ROBOT', password: 'not-allowed' },
      { ...base, role: 'ROBOT', avatarUrl: 'https://example.com/avatar.png' }, { ...base, role: 'ROBOT', projectId: 'other' }]) {
      await request(app).post(path).set('x-project-key', key.apiKey).send(body).expect(400);
    }
    expect(store.listAccounts(project.id)).toEqual([]);
    await create('ROBOT', 'same-username').expect(201);
    await create('AGENT', 'same-username').expect(409).expect(response => expect(response.body.code).toBe('ACCOUNT_USERNAME_EXISTS'));
    await create('ROBOT', 'test-admin').expect(409);
  });

  it('denies missing and wrong credentials, cross-project access, deleted accounts, and administrator access', async () => {
    const { app, store, project, path, create, key } = fixture();
    const ai = await create('ROBOT').expect(201);
    const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 20 });
    const outsider = store.createAccount({ projectId: other.id, username: 'outsider', displayName: '其他客服', role: 'AGENT', password: 'agent-password' }).account;
    for (const [method, suffix] of [['get', ''], ['post', ''], ['get', `/${ai.body.account.id}`], ['patch', `/${ai.body.account.id}`]] as const) {
      await request(app)[method](path + suffix).expect(401);
      await request(app)[method](path + suffix).set('x-api-key', ai.body.apiKey).expect(401);
      await request(app)[method](path + suffix).set('x-project-key', ai.body.apiKey).expect(401);
      await request(app)[method](`/api/open/projects/${other.id}/accounts${suffix}`).set('x-project-key', key.apiKey)
        .expect(403).expect(response => expect(response.body.code).toBe('PROJECT_KEY_FORBIDDEN'));
    }
    for (const id of [outsider.id, store.getAccountByUsername('test-admin')!.id]) {
      await request(app).get(`${path}/${id}`).set('x-project-key', key.apiKey).expect(404);
      await request(app).patch(`${path}/${id}`).set('x-project-key', key.apiKey).send({ displayName: '越权' }).expect(404);
    }
    store.deleteAccount(ai.body.account.id, project.id);
    await request(app).get(`${path}/${ai.body.account.id}`).set('x-project-key', key.apiKey).expect(404);
    store.updateProjectAccessKey(key.accessKey.id, project.id, 'DISABLED');
    await request(app).get(path).set('x-project-key', key.apiKey).expect(401);
  });

  it('keeps legacy robot routes restricted to AI while unified queries include agents', async () => {
    const { app, path, key, create, project } = fixture();
    const agent = await create('AGENT').expect(201);
    const legacy = `/api/open/projects/${project.id}/robots`;
    const robot = await request(app).post(legacy).set('x-project-key', key.apiKey).send({ username: 'legacy-ai', displayName: '旧系统 AI' }).expect(201);
    expect(robot.body.robot.role).toBe('ROBOT'); expect(robot.body.apiKey).toMatch(/^ai_/);
    const legacyList = await request(app).get(legacy).set('x-project-key', key.apiKey).expect(200);
    expect(legacyList.body.robots).toHaveLength(1);
    await request(app).get(`${legacy}/${agent.body.account.id}`).set('x-project-key', key.apiKey).expect(404);
    await request(app).patch(`${legacy}/${agent.body.account.id}`).set('x-project-key', key.apiKey).send({ displayName: '不可修改客服' }).expect(404);
    const all = await request(app).get(path).set('x-project-key', key.apiKey).expect(200);
    expect(all.body.accounts).toHaveLength(2);
  });

  it('broadcasts open API profile changes and disconnects live agents when credentials change', async () => {
    const { app, httpServer, create, path, key } = fixture();
    const agent = await create('AGENT').expect(201);
    const login = await request(app).post('/api/auth/login').send({ username: 'agent', password: 'agent-password' }).expect(200);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server address');
    const socket: Socket = connect(`http://127.0.0.1:${address.port}`, { auth: { token: login.body.token }, transports: ['websocket'], autoConnect: false, reconnection: false });
    cleanups.push(async () => { socket.disconnect(); });
    const event = <T>(name: string) => new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { socket.off(name, receive); reject(new Error(`Timed out: ${name}`)); }, 2500);
      const receive = (value: T) => { clearTimeout(timer); resolve(value); };
      socket.once(name, receive);
    });
    const connected = event('connect'); socket.connect(); await connected;
    const profile = event<{ displayName: string }>('account.profile.updated');
    await request(app).patch(`${path}/${agent.body.account.id}`).set('x-project-key', key.apiKey).send({ displayName: '开放接口新昵称' }).expect(200);
    expect((await profile).displayName).toBe('开放接口新昵称');
    const disconnected = event('disconnect');
    await request(app).patch(`${path}/${agent.body.account.id}`).set('x-project-key', key.apiKey).send({ password: 'new-password' }).expect(200);
    await disconnected;
    expect(socket.connected).toBe(false);
  });
});
