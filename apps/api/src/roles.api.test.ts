import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { allPermissions } from './permissions.js';
import { WebhookDispatcher, createSigningSecret, encryptSigningSecret } from './webhooks.js';

const cleanups: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fixture() {
  const store = new Store(':memory:'); store.initializeAdministrator({ username: 'role-admin', password: 'admin-password' });
  const application = createApplication({ store });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const project = store.createProject({ name: '角色项目', idleTimeoutMinutes: 20 });
  const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 20 });
  const member = store.createAccount({ projectId: project.id, username: 'role-member', displayName: '业务成员', role: 'AGENT', password: 'password' }).account;
  const peer = store.createAccount({ projectId: project.id, username: 'role-peer', displayName: '同组成员', role: 'AGENT', password: 'password' }).account;
  const ai = store.createAccount({ projectId: project.id, username: 'role-ai', displayName: '调度 AI', role: 'ROBOT' });
  const target = store.createAccount({ projectId: project.id, username: 'receiver-ai', displayName: '接收 AI', role: 'ROBOT' });
  const admin = store.getAccountByUsername('role-admin')!;
  const auth = `Bearer ${store.createSession(member.id).token}`;
  const peerAuth = `Bearer ${store.createSession(peer.id).token}`;
  const adminAuth = `Bearer ${store.createSession(admin.id).token}`;
  const change = (id: string, permissions: string[]) => {
    const account = store.getAccount(id)!;
    const role = store.roles.create({ name: `权限 ${id} ${store.roles.list().length}`, roleType: account.role === 'ROBOT' ? 'AI' : 'MEMBER', permissions });
    store.updateAccount(id, account.projectId!, { roleId: role.id }); return role;
  };
  const create = (type: 'CHAT' | 'APPROVAL' = 'CHAT', targetAccountId?: string) => store.createTicket({ projectId: project.id, robotId: ai.account.id, targetAccountId, title: '权限测试', content: '需要确认', type, ...(type === 'APPROVAL' ? { options: ['允许', '拒绝'] } : {}) }).ticket;
  return { ...application, project, other, member, peer, ai, target, adminAuth, auth, peerAuth, change, create };
}

describe('permission roles', () => {
  it('initializes only two complete role configurations without projects or business accounts', () => {
    const store = new Store(':memory:'); cleanups.push(() => store.db.close());
    const roles = store.roles.list(); expect(roles).toHaveLength(2);
    for (const role of roles) { expect(role.permissions).toEqual(allPermissions(role.roleType)); expect(role.description).toBe(''); expect(role.isDefault).toBe(true); expect(role.accountCount).toBe(0); }
    expect(store.listProjects()).toEqual([]); expect(store.db.prepare('SELECT COUNT(*) total FROM accounts').get()?.total).toBe(0);
  });

  it('allows optional descriptions and validates role types, names and permission dependencies', async () => {
    const { app, adminAuth } = fixture();
    const created = await request(app).post('/api/roles').set('Authorization', adminAuth).send({ name: '审批员', roleType: 'MEMBER', permissions: ['approval.decide'] }).expect(201);
    expect(created.body.role).toMatchObject({ description: '', permissions: ['ticket.read', 'approval.accept', 'approval.decide'] });
    await request(app).post('/api/roles').set('Authorization', adminAuth).send({ name: '审批员', roleType: 'MEMBER', permissions: [] }).expect(409);
    await request(app).post('/api/roles').set('Authorization', adminAuth).send({ name: '错误', roleType: 'MEMBER', permissions: ['ai.read'] }).expect(400);
    await request(app).patch(`/api/roles/${created.body.role.id}`).set('Authorization', adminAuth).send({ roleType: 'AI' }).expect(400);
    const updated = await request(app).patch(`/api/roles/${created.body.role.id}`).set('Authorization', adminAuth).send({ description: '处理财务审批', permissions: [] }).expect(200);
    expect(updated.body.role.permissions).toEqual([]);
    await request(app).get('/api/roles').expect(401);
  });

  it('atomically transfers active and disabled accounts when deleting a default role and preserves their identities', async () => {
    const { app, store, project, other, member, peer, adminAuth } = fixture();
    const old = store.roles.resolve('MEMBER');
    const replacement = store.roles.create({ name: '新企业角色', roleType: 'MEMBER', permissions: ['ticket.read'] });
    const outsider = store.createAccount({ projectId: other.id, username: 'other-member', displayName: '其他项目成员', role: 'AGENT', password: 'password' }).account;
    store.updateAccount(peer.id, project.id, { status: 'DISABLED' });
    const before = store.db.prepare('SELECT id,username,password_hash,project_id FROM accounts WHERE role_id=? ORDER BY id').all(old.id);
    await request(app).delete(`/api/roles/${old.id}`).set('Authorization', adminAuth).expect(409);
    const wrong = store.roles.resolve('AI');
    await request(app).delete(`/api/roles/${old.id}`).set('Authorization', adminAuth).send({ replacementRoleId: wrong.id }).expect(400);
    expect(store.getAccount(member.id)?.roleId).toBe(old.id);
    await request(app).delete(`/api/roles/${old.id}`).set('Authorization', adminAuth).send({ replacementRoleId: replacement.id }).expect(204);
    expect(store.roles.get(old.id)).toBeNull(); expect(store.roles.resolve('MEMBER').id).toBe(replacement.id);
    for (const id of [member.id, peer.id, outsider.id]) expect(store.getAccount(id)?.roleId).toBe(replacement.id);
    expect(store.db.prepare('SELECT id,username,password_hash,project_id FROM accounts WHERE role_id=? ORDER BY id').all(replacement.id)).toEqual(before);
    await request(app).delete(`/api/roles/${replacement.id}`).set('Authorization', adminAuth).expect(409);
    const empty = store.roles.create({ name: '可删除', roleType: 'AI', permissions: [] });
    await request(app).delete(`/api/roles/${empty.id}`).set('Authorization', adminAuth).expect(204);
  });

  it('supports new account role fields and legacy clients without exposing secrets in identity summaries', async () => {
    const { app, store, project, adminAuth, ai } = fixture();
    const access = store.createProjectAccessKey(project.id, '业务系统').apiKey;
    const role = store.roles.create({ name: '资金审批', roleType: 'MEMBER', description: '核验付款', permissions: ['approval.decide'] });
    const listing = await request(app).get(`/api/open/projects/${project.id}/roles?roleType=MEMBER`).set('x-project-key', access).expect(200);
    expect(listing.body.roles.some((item: { id: string }) => item.id === role.id)).toBe(true);
    const created = await request(app).post(`/api/open/projects/${project.id}/accounts`).set('x-project-key', access)
      .send({ username: 'new-member', displayName: '财务负责人', roleType: 'MEMBER', roleId: role.id, description: '负责华东', password: 'password' }).expect(201);
    expect(created.body.account).toMatchObject({ role: 'AGENT', roleType: 'MEMBER', roleId: role.id, description: '负责华东', roleInfo: { name: '资金审批', description: '核验付款' } });
    await request(app).patch(`/api/open/projects/${project.id}/accounts/${created.body.account.id}`).set('x-project-key', access).send({ roleId: store.roles.resolve('AI').id }).expect(400);
    const old = await request(app).post(`/api/open/projects/${project.id}/accounts`).set('x-project-key', access).send({ username: 'old-ai-client', displayName: '兼容 AI', role: 'ROBOT' }).expect(201);
    expect(old.body.account.roleId).toBe(store.roles.resolve('AI').id);
    const found = await request(app).get(`/api/ai/projects/${project.id}/accounts`).query({ roleType: 'MEMBER', roleId: role.id }).set('x-api-key', ai.apiKey!).expect(200);
    expect(found.body.accounts[0]).toMatchObject({ roleId: role.id, roleInfo: { description: '核验付款' }, capabilities: { receiveApproval: true } });
    expect(JSON.stringify(found.body)).not.toMatch(/password_hash|api_key|openimUserId|totp|permissions/);
    await request(app).get(`/api/open/projects/${project.id}/roles`).set('x-api-key', ai.apiKey!).expect(401);
    await request(app).get('/api/roles').set('Authorization', adminAuth).expect(200);
  });

  it('hides unreadable tickets and counts, including guessed IDs and ended history', async () => {
    const { app, store, member, auth, create, change } = fixture();
    const publicTicket = create(); const owned = create('CHAT', member.id); store.acceptTicket(owned.id, member.id);
    change(member.id, []);
    const none = await request(app).get('/api/tickets?scope=all').set('Authorization', auth).expect(200);
    expect(none.body.pagination.total).toBe(0);
    for (const ticket of [publicTicket, owned]) await request(app).get(`/api/tickets/${ticket.id}`).set('Authorization', auth).expect(403);
    change(member.id, ['ticket.read']);
    const page = await request(app).get('/api/tickets?scope=all').set('Authorization', auth).expect(200);
    expect(page.body.tickets.map((ticket: { id: string }) => ticket.id)).toEqual([owned.id]);
    store.closeTicket(owned.id, 'CLOSED_MANUAL', '已结束', member.id);
    await request(app).get(`/api/tickets/${owned.id}`).set('Authorization', auth).expect(403);
    expect((await request(app).get('/api/tickets?scope=closed').set('Authorization', auth)).body.pagination.total).toBe(0);
  });

  it('denies all write actions for a read-only enterprise role', async () => {
    const { app, store, member, peer, target, auth, create, change } = fixture();
    const ticket = create('APPROVAL', member.id); store.acceptTicket(ticket.id, member.id);
    change(member.id, ['ticket.read', 'public.read']);
    const base = `/api/tickets/${ticket.id}`;
    for (const [path, body] of [['messages', { content: '无权发送' }], ['decision', { option: '允许' }], ['release', {}], ['close', {}], ['transfer', { targetAccountId: peer.id }], ['transfer', { targetAccountId: target.account.id }]] as const) {
      await request(app).post(`${base}/${path}`).set('Authorization', auth).send(body).expect(403);
    }
    await request(app).post('/api/tickets').set('Authorization', auth).send({ targetAccountId: target.account.id, title: '无权', content: '无权' }).expect(403);
    await request(app).get('/api/collaboration/accounts').set('Authorization', auth).expect(403);
    await request(app).post(`/api/tickets/${create().id}/accept`).set('Authorization', auth).expect(403);
    expect(store.listMessages(ticket.id)).toHaveLength(1); expect(store.getTicket(ticket.id)?.status).toBe('PROCESSING');
  });

  it.each([['transfer.member'], ['transfer.ai'], []])('enforces transfer permissions %j on both directories and writes', async (...args) => {
    const permissions = args as string[];
    const { app, store, member, peer, target, auth, create, change } = fixture();
    const ticket = create('CHAT', member.id); store.acceptTicket(ticket.id, member.id); change(member.id, ['ticket.read', ...permissions]);
    const path = `/api/tickets/${ticket.id}`;
    if (!permissions.length) { await request(app).get(`${path}/transfer-targets`).set('Authorization', auth).expect(403); return; }
    const allowedAi = permissions.includes('transfer.ai');
    const candidates = await request(app).get(`${path}/transfer-targets`).set('Authorization', auth).expect(200);
    expect(candidates.body.accounts.map((item: { role: string }) => item.role)).toEqual([allowedAi ? 'ROBOT' : 'AGENT']);
    await request(app).get(`${path}/transfer-targets?role=${allowedAi ? 'AGENT' : 'ROBOT'}`).set('Authorization', auth).expect(403);
    await request(app).post(`${path}/transfer`).set('Authorization', auth).send({ targetAccountId: allowedAi ? peer.id : target.account.id }).expect(403);
    const result = await request(app).post(`${path}/transfer`).set('Authorization', auth).send({ targetAccountId: allowedAi ? target.account.id : peer.id }).expect(200);
    expect(result.body.ticket.status).toBe(allowedAi ? 'PROCESSING' : 'WAITING');
  });

  it('restricts AI directory types, creation scope and unavailable recipients', async () => {
    const { app, project, ai, target, member, change } = fixture();
    change(ai.account.id, ['directory.member', 'chat.create.member']);
    const directory = await request(app).get(`/api/ai/projects/${project.id}/accounts`).set('x-api-key', ai.apiKey!).expect(200);
    expect(directory.body.accounts.every((account: { roleType: string }) => account.roleType === 'MEMBER')).toBe(true);
    await request(app).get(`/api/ai/projects/${project.id}/accounts?role=ROBOT`).set('x-api-key', ai.apiKey!).expect(403);
    const path = `/api/ai/projects/${project.id}/tickets`;
    for (const body of [{}, { targetAccountId: target.account.id }, { targetAccountId: member.id, type: 'APPROVAL', options: ['允许', '拒绝'] }]) {
      await request(app).post(path).set('x-api-key', ai.apiKey!).send({ title: '权限', content: '上下文', ...body }).expect(403);
    }
    await request(app).post(path).set('x-api-key', ai.apiKey!).send({ title: '允许', content: '上下文', targetAccountId: member.id }).expect(201);
    change(member.id, []);
    await request(app).post(path).set('x-api-key', ai.apiKey!).send({ title: '不可接收', content: '上下文', targetAccountId: member.id }).expect(409);
  });

  it('separates AI query, reply, context, decision and close permissions', async () => {
    const { app, ai, target, change, create } = fixture();
    const chat = create('CHAT', target.account.id); const approval = create('APPROVAL', target.account.id);
    change(ai.account.id, ['ai.read']); change(target.account.id, ['ai.read']);
    for (const [id, key] of [[chat.id, ai.apiKey!], [chat.id, target.apiKey!], [approval.id, ai.apiKey!]] as const) {
      await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', key).send({ content: '无权' }).expect(403);
      await request(app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', key).send({ message: '无权结束' }).expect(403);
    }
    await request(app).post(`/api/ai/tickets/${approval.id}/decision`).set('x-api-key', target.apiKey!).send({ option: '允许' }).expect(403);
    change(target.account.id, ['ai.decide']);
    await request(app).post(`/api/ai/tickets/${approval.id}/decision`).set('x-api-key', target.apiKey!).send({ option: '允许' }).expect(200);
    change(ai.account.id, []);
    await request(app).get('/api/ai/tickets').set('x-api-key', ai.apiKey!).expect(403);
    await request(app).get(`/api/ai/tickets/${chat.id}/messages`).set('x-api-key', ai.apiKey!).expect(403);
  });

  it('filters AI recipients by ticket type without disabling supported approval reception', async () => {
    const { app, project, ai, target, auth, change } = fixture();
    change(ai.account.id, ['ai.read']); change(target.account.id, ['approval.receive', 'ai.decide']);
    const candidates = await request(app).get('/api/collaboration/accounts').set('Authorization', auth).expect(200);
    expect(candidates.body.accounts).toEqual([]);
    change(ai.account.id, allPermissions('AI'));
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!).send({ targetAccountId: target.account.id, title: '不可对话', content: '测试' }).expect(409);
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!).send({ targetAccountId: target.account.id, title: '可以审批', content: '测试', type: 'APPROVAL', options: ['是', '否'] }).expect(201);
  });

  it('keeps message, approval and webhook identity snapshots after role edits or deletion', async () => {
    const { app, store, member, auth, adminAuth, create } = fixture();
    const before = store.getAccount(member.id)!; const ticket = create('APPROVAL', member.id);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', auth).expect(200);
    const decided = await request(app).post(`/api/tickets/${ticket.id}/decision`).set('Authorization', auth).send({ option: '允许' }).expect(200);
    expect(decided.body.message.sender).toMatchObject({ id: member.id, roleId: before.roleId });
    const replacement = store.roles.create({ name: '迁移后角色', roleType: 'MEMBER', permissions: ['ticket.read', 'history.read'] });
    await request(app).delete(`/api/roles/${before.roleId}`).set('Authorization', adminAuth).send({ replacementRoleId: replacement.id }).expect(204);
    const history = await request(app).get(`/api/tickets/${ticket.id}`).set('Authorization', auth).expect(200);
    expect(history.body.ticket.assignee.roleId).toBe(replacement.id);
    expect(history.body.ticket.decisionActor.roleId).toBe(before.roleId);
    expect(history.body.messages.at(-1).sender.roleId).toBe(before.roleId);
    const event = store.db.prepare("SELECT payload FROM outbox_events WHERE ticket_id=? AND event_type='ticket.approval.completed'").get(ticket.id)!;
    expect(JSON.parse(String(event.payload)).actor.roleId).toBe(before.roleId);
  });

  it('stops queued AI-specific webhooks when that AI loses read access', async () => {
    const { store, project, ai, create, change } = fixture(); let calls = 0;
    const hook = store.createWebhook({ projectId: project.id, robotId: ai.account.id, name: 'AI 订阅', url: 'https://example.com/hook', eventTypes: ['ticket.created'], timeoutSeconds: 1, maxRetries: 0, signingSecretEncrypted: encryptSigningSecret(createSigningSecret()) });
    create(); const delivery = store.listWebhookDeliveries(hook.id)[0]!; expect(delivery).toBeTruthy(); change(ai.account.id, []);
    const dispatcher = new WebhookDispatcher(store, async () => { calls++; return new Response('ok'); });
    const result = await dispatcher.deliverById(delivery.id); expect(result?.status).toBe('FAILED'); expect(calls).toBe(0);
  });

  it('updates online permissions and blocks old subscriptions immediately', async () => {
    const { app, store, httpServer, project, member, peer, ai, auth, peerAuth, adminAuth, change, create } = fixture();
    const role = change(member.id, allPermissions('MEMBER'));
    const ticket = create('CHAT', member.id); store.acceptTicket(ticket.id, member.id);
    const peerTicket = create('CHAT', peer.id); store.acceptTicket(peerTicket.id, peer.id);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address(); if (!address || typeof address === 'string') throw new Error('No port'); const url = `http://127.0.0.1:${address.port}`;
    const sockets: Socket[] = []; cleanups.push(() => { for (const socket of sockets) socket.disconnect(); });
    const next = <T>(socket: Socket, name: string) => new Promise<T>((resolve, reject) => {
      const receive = (value: T) => { clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { socket.off(name, receive); reject(new Error(`Missing ${name}`)); }, 2000); socket.once(name, receive);
    });
    async function open(token: string) { const socket = connect(url, { auth: { token }, transports: ['websocket'], autoConnect: false, reconnection: false }); sockets.push(socket); const ready = next(socket, 'connect'); socket.connect(); await ready; return socket; }
    const socket = await open(auth.slice(7)); const observer = await open(peerAuth.slice(7)); socket.emit('ticket.join', ticket.id);
    const changed = next<{ account: { permissions: string[] } }>(socket, 'account.permissions.updated');
    await request(app).patch(`/api/roles/${role.id}`).set('Authorization', adminAuth).send({ permissions: [] }).expect(200);
    expect((await changed).account.permissions).toEqual([]);
    const leaks: unknown[] = []; socket.on('ticket.created', value => leaks.push(value)); socket.on('message.created', value => leaks.push(value)); socket.emit('ticket.join', ticket.id);
    await request(app).get(`/api/tickets/${ticket.id}`).set('Authorization', auth).expect(403);
    const visible = next(observer, 'ticket.created');
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!).send({ title: '公开新单', content: '只有有权成员可见' }).expect(201); await visible;
    await request(app).post(`/api/tickets/${peerTicket.id}/messages`).set('Authorization', peerAuth).send({ content: '其他人的消息' }).expect(201);
    await new Promise(resolve => setTimeout(resolve, 30)); expect(leaks).toEqual([]);
  });

  it('migrates old accounts without resetting defaults, credentials or history on subsequent restarts', () => {
    const directory = mkdtempSync(join(tmpdir(), 'role-migration-')); cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'data.sqlite'); const first = new Store(path);
    const project = first.createProject({ name: '迁移项目', idleTimeoutMinutes: 999, waitingTimeoutMinutes: 999 });
    const account = first.createAccount({ projectId: project.id, username: 'existing-ai', displayName: '已有 AI', role: 'ROBOT' });
    const ticket = first.createTicket({ projectId: project.id, robotId: account.account.id, title: '已有工单', content: '原有内容' });
    first.db.exec('DROP INDEX idx_accounts_permission_role; ALTER TABLE accounts DROP COLUMN role_id; ALTER TABLE messages DROP COLUMN sender_identity; ALTER TABLE tickets DROP COLUMN decision_identity; DROP TABLE role_defaults; DROP TABLE permission_roles;'); first.db.close();
    const migrated = new Store(path); expect(migrated.robotByApiKey(account.apiKey!)?.roleInfo?.name).toBe('默认 AI 角色');
    const role = migrated.roles.resolve('AI'); expect(migrated.getAccount(account.account.id)?.roleId).toBe(role.id);
    expect(migrated.listMessages(ticket.ticket.id)[0]).toMatchObject({ content: '原有内容', sender: null });
    migrated.roles.update(role.id, { permissions: ['ai.read'], description: '保留配置' }); migrated.db.close();
    const reopened = new Store(path); expect(reopened.roles.resolve('AI')).toMatchObject({ id: role.id, permissions: ['ai.read'], description: '保留配置' });
    expect(reopened.robotByApiKey(account.apiKey!)?.id).toBe(account.account.id); expect(reopened.getProject(project.id)?.idleTimeoutMinutes).toBe(999); reopened.db.close();
  });
});
