import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';

afterEach(() => vi.unstubAllEnvs());

describe('clean installation and administrator initialization', () => {
  it('starts production with only the configured admin, then lets them create their own project and accounts', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('WEBHOOK_ENCRYPTION_KEY', 'initialization-test-encryption-key');
    vi.stubEnv('INITIAL_ADMIN_USERNAME', 'deployment-owner');
    vi.stubEnv('INITIAL_ADMIN_PASSWORD', 'owner-specific-password');
    const store = new Store(':memory:');
    const { app } = createApplication({ store, im: new MockImGateway() });
    const accounts = store.db.prepare('SELECT username, role, project_id FROM accounts').all();
    expect(accounts).toEqual([{ username: 'deployment-owner', role: 'ADMIN', project_id: null }]);
    for (const table of ['projects', 'tickets', 'messages', 'project_access_keys', 'project_webhooks', 'outbox_events', 'webhook_deliveries', 'sessions']) {
      expect(store.db.prepare(`SELECT COUNT(*) count FROM ${table}`).get()?.count).toBe(0);
    }
    expect(store.robotByApiKey('demo-ai-key')).toBeNull();
    for (const username of ['admin', 'kefu1', 'kefu2', 'demo-bot']) expect(store.getAccountByUsername(username)).toBeNull();
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' }).expect(401);
    const login = await request(app).post('/api/auth/login')
      .send({ username: 'deployment-owner', password: 'owner-specific-password' }).expect(200);
    expect(login.body.account.role).toBe('ADMIN');
    const authorization = `Bearer ${String(login.body.token)}`;
    const empty = await request(app).get('/api/projects').set('Authorization', authorization).expect(200);
    expect(empty.body.projects).toEqual([]);
    const project = await request(app).post('/api/projects').set('Authorization', authorization)
      .send({ name: '客户自己的项目' }).expect(201);
    const projectId = String(project.body.project.id);
    await request(app).post(`/api/projects/${projectId}/accounts`).set('Authorization', authorization)
      .send({ username: 'customer-agent', displayName: '客户客服', role: 'AGENT', password: 'customer-password' }).expect(201);
    const robot = await request(app).post(`/api/projects/${projectId}/accounts`).set('Authorization', authorization)
      .send({ username: 'customer-ai', displayName: '客户 AI', role: 'ROBOT' }).expect(201);
    expect(robot.body.apiKey).toMatch(/^ai_/);
    expect(store.listProjects()).toHaveLength(1);
    expect(store.listAccounts(projectId)).toHaveLength(2);
    expect(store.listTickets({ projectId })).toEqual([]);
    expect(store.listWebhooks(projectId)).toEqual([]);
  });

  it.each([
    {},
    { username: 'owner' },
    { password: 'configured-password' },
    { username: 'xy', password: 'configured-password' },
    { username: 'invalid user', password: 'configured-password' },
    { username: 'owner', password: '12345' },
    { username: 'owner', password: '      ' },
    { username: 'owner', password: 'x'.repeat(101) },
  ])('rejects missing or invalid initial credentials without leaving partial data: %j', input => {
    const store = new Store(':memory:');
    try {
      expect(() => store.initializeAdministrator(input)).toThrow(/INITIAL_ADMIN_/);
      expect(store.listProjects()).toEqual([]);
      expect(store.db.prepare('SELECT COUNT(*) count FROM accounts').get()?.count).toBe(0);
      expect(store.initializeAdministrator({ username: 'configured-owner', password: 'configured-password' })).toBe(true);
    } finally { store.db.close(); }
  });

  it('fails application startup with a clear configuration error when a new installation has no credentials', () => {
    vi.stubEnv('INITIAL_ADMIN_USERNAME', ''); vi.stubEnv('INITIAL_ADMIN_PASSWORD', '');
    const store = new Store(':memory:');
    try {
      expect(() => createApplication({ store, im: new MockImGateway() })).toThrow(/首次启动.*INITIAL_ADMIN_USERNAME.*INITIAL_ADMIN_PASSWORD/);
      expect(store.db.prepare('SELECT COUNT(*) count FROM accounts').get()?.count).toBe(0);
    } finally { store.db.close(); }
  });

  it('preserves administrator credentials, sessions and business data across database reopen and config changes', () => {
    const directory = mkdtempSync(join(tmpdir(), 'im-initialization-'));
    const path = join(directory, 'installation.sqlite');
    const first = new Store(path);
    let reopened: Store | undefined;
    try {
      first.initializeAdministrator({ username: 'original-owner', password: 'original-password' });
      const admin = first.getAccountByUsername('original-owner')!;
      const session = first.createSession(admin.id);
      const project = first.createProject({ name: '已有客户项目', idleTimeoutMinutes: 10 });
      const agent = first.createAccount({ projectId: project.id, username: 'existing-agent', displayName: '已有客服', role: 'AGENT', password: 'existing-password' }).account;
      const robot = first.createAccount({ projectId: project.id, username: 'existing-ai', displayName: '已有 AI', role: 'ROBOT' });
      const ticket = first.createTicket({ projectId: project.id, robotId: robot.account.id, title: '已有工单', content: '保留的消息' }).ticket;
      first.updateProfile(admin.id, { displayName: '已配置管理员' });
      reopened = new Store(path);
      expect(reopened.initializeAdministrator({ username: 'replacement-owner', password: 'replacement-password' })).toBe(false);
      expect(reopened.initializeAdministrator({})).toBe(false);
      expect(reopened.getAccountByUsername('replacement-owner')).toBeNull();
      expect(reopened.getAccount(admin.id)).toMatchObject({ displayName: '已配置管理员', username: 'original-owner' });
      expect(reopened.verifyPasswordForAccount(admin.id, 'original-password')).toBe(true);
      expect(reopened.verifyPasswordForAccount(admin.id, 'replacement-password')).toBe(false);
      expect(reopened.accountBySession(session.token)?.id).toBe(admin.id);
      expect(reopened.listProjects()).toEqual([project]);
      expect(reopened.getAccount(agent.id)).toEqual(agent);
      expect(reopened.robotByApiKey(robot.apiKey!)?.id).toBe(robot.account.id);
      expect(reopened.getTicket(ticket.id)).toEqual(ticket);
      expect(reopened.listMessages(ticket.id).some(message => message.content === '保留的消息')).toBe(true);
      expect(reopened.db.prepare("SELECT COUNT(*) count FROM accounts WHERE role = 'ADMIN'").get()?.count).toBe(1);
    } finally {
      reopened?.db.close(); first.db.close(); rmSync(directory, { recursive: true, force: true });
    }
  });

  it('never replaces an existing account with a colliding bootstrap username', () => {
    const store = new Store(':memory:');
    try {
      const project = store.createProject({ name: '已有业务项目', idleTimeoutMinutes: 20 });
      const agent = store.createAccount({ projectId: project.id, username: 'same-username', displayName: '已有客服', role: 'AGENT', password: 'agent-password' }).account;
      expect(() => store.initializeAdministrator({ username: agent.username, password: 'owner-password' })).toThrow(/已被现有账号使用/);
      expect(store.getAccount(agent.id)).toEqual(agent);
      expect(store.verifyPasswordForAccount(agent.id, 'agent-password')).toBe(true);
      expect(store.initializeAdministrator({ username: 'another-owner', password: 'owner-password' })).toBe(true);
      expect(store.listProjects()).toEqual([project]);
    } finally { store.db.close(); }
  });

  it('does not create another administrator when an existing one is disabled', () => {
    const store = new Store(':memory:');
    try {
      store.initializeAdministrator({ username: 'existing-owner', password: 'owner-password' });
      store.db.prepare("UPDATE accounts SET status = 'DISABLED' WHERE role = 'ADMIN'").run();
      expect(store.initializeAdministrator({ username: 'another-owner', password: 'another-password' })).toBe(false);
      expect(store.db.prepare("SELECT COUNT(*) count FROM accounts WHERE role = 'ADMIN'").get()?.count).toBe(1);
    } finally { store.db.close(); }
  });
});
