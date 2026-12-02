import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { createSigningSecret, encryptSigningSecret, WebhookDispatcher } from './webhooks.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fixture() {
  const store = new Store(':memory:'); store.initializeAdministrator({ username: 'test-admin', password: 'admin-password' });
  const application = createApplication({ store, webhookDispatcher: new WebhookDispatcher(store, async () => new Response('ok')) });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const project = store.createProject({ name: '定向协作项目', idleTimeoutMinutes: 20, waitingTimeoutMinutes: 5 });
  const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 20 });
  const ai = store.createAccount({ projectId: project.id, username: 'source-ai', displayName: '调度 AI', description: '协调业务任务', role: 'ROBOT' });
  const target = store.createAccount({ projectId: project.id, username: 'target-ai', displayName: '库存 AI', description: '查询库存与补货计划', role: 'ROBOT' });
  const agent = store.createAccount({ projectId: project.id, username: 'finance-agent', displayName: '财务成员', description: '退款和发票审批', role: 'AGENT', password: 'agent-password' }).account;
  const observer = store.createAccount({ projectId: project.id, username: 'other-agent', displayName: '其他成员', role: 'AGENT', password: 'agent-password' }).account;
  const outsider = store.createAccount({ projectId: other.id, username: 'outside-ai', displayName: '其他项目 AI', role: 'ROBOT' });
  const admin = store.getAccountByUsername('test-admin')!;
  const agentAuth = `Bearer ${store.createSession(agent.id).token}`;
  const observerToken = store.createSession(observer.id).token;
  const adminAuth = `Bearer ${store.createSession(admin.id).token}`;
  const aiCreate = (targetAccountId?: string, type: 'CHAT' | 'APPROVAL' = 'CHAT') => request(application.app)
    .post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!)
    .send({ title: '定向问题', content: '请协助检查库存', targetAccountId, type, ...(type === 'APPROVAL' ? { options: ['允许', '拒绝'] } : {}) });
  const humanCreate = () => request(application.app).post('/api/tickets').set('Authorization', agentAuth)
    .send({ targetAccountId: target.account.id, title: '人工询问库存', content: '请查询可售库存' });
  return { ...application, project, other, ai, target, agent, observer, outsider, admin, agentAuth, observerToken, adminAuth, aiCreate, humanCreate };
}

describe('account descriptions and participant discovery', () => {
  it('creates, edits, clears and exposes optional descriptions without exposing credentials', async () => {
    const { app, store, project, agent, agentAuth, adminAuth, ai } = fixture();
    const key = store.createProjectAccessKey(project.id, '外部系统').apiKey;
    const created = await request(app).post(`/api/open/projects/${project.id}/accounts`).set('x-project-key', key)
      .send({ role: 'ROBOT', username: 'described-ai', displayName: '数据分析', description: '  统计报表与趋势分析  ' }).expect(201);
    expect(created.body.account.description).toBe('统计报表与趋势分析');
    await request(app).patch(`/api/open/projects/${project.id}/accounts/${created.body.account.id}`).set('x-project-key', key).send({ description: '' }).expect(200);
    expect(store.getAccount(created.body.account.id)?.description).toBe('');
    await request(app).patch(`/api/projects/${project.id}/accounts/${agent.id}`).set('Authorization', adminAuth).send({ description: '成员职责已调整' }).expect(200);
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth).send({ description: '财务退款人工复核' }).expect(200);
    const directory = await request(app).get(`/api/ai/projects/${project.id}/accounts?keyword=${encodeURIComponent('人工复核')}`).set('x-api-key', ai.apiKey!).expect(200);
    expect(directory.body.accounts).toHaveLength(1);
    expect(directory.body.accounts[0]).toMatchObject({ id: agent.id, description: '财务退款人工复核', role: 'AGENT' });
    expect(Object.keys(directory.body.accounts[0]).sort()).toEqual(['id', 'projectId', 'username', 'displayName', 'description', 'role', 'avatarUrl', 'avatarColor', 'roleType', 'roleId', 'roleInfo', 'capabilities'].sort());
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth).send({ description: 'x'.repeat(1001) }).expect(400);
  });

  it('searches only active same-project peers by username, nickname or description with role filtering', async () => {
    const { app, store, project, other, ai, target, agent, admin } = fixture();
    const disabled = store.createAccount({ projectId: project.id, username: 'disabled-ai', displayName: '停用 AI', role: 'ROBOT' }).account;
    store.updateAccount(disabled.id, project.id, { status: 'DISABLED' });
    for (const keyword of ['target-ai', '库存', '补货']) {
      const result = await request(app).get(`/api/ai/projects/${project.id}/accounts`).query({ keyword, role: 'ROBOT' }).set('x-api-key', ai.apiKey!).expect(200);
      expect(result.body.accounts.map((item: { id: string }) => item.id)).toEqual([target.account.id]);
    }
    const all = await request(app).get(`/api/ai/projects/${project.id}/accounts`).set('x-api-key', ai.apiKey!).expect(200);
    expect(all.body.accounts.map((item: { id: string }) => item.id)).toContain(agent.id);
    for (const id of [ai.account.id, disabled.id, admin.id]) expect(all.body.accounts.some((item: { id: string }) => item.id === id)).toBe(false);
    await request(app).get(`/api/ai/projects/${other.id}/accounts`).set('x-api-key', ai.apiKey!).expect(403);
    await request(app).get(`/api/ai/projects/${project.id}/accounts`).expect(401);
  });
});

describe('account picker server pagination', () => {
  it('returns bounded AI-only pages with stable ordering and pagination metadata', async () => {
    const { app, store, project, agentAuth } = fixture();
    for (let index = 0; index < 28; index++) store.createAccount({ projectId: project.id, username: `page-ai-${index}`, displayName: `分页 AI ${index}`, role: 'ROBOT' });
    store.db.prepare('UPDATE accounts SET created_at = ? WHERE project_id = ?').run('2026-12-02T00:00:00.000Z', project.id);
    const ids: string[] = [];
    for (let page = 1; page <= 3; page++) {
      const response = await request(app).get('/api/collaboration/accounts').query({ page }).set('Authorization', agentAuth).expect(200);
      expect(response.body.pagination).toEqual({ page, pageSize: 10, total: 30, totalPages: 3 });
      expect(response.body.accounts).toHaveLength(10);
      for (const account of response.body.accounts) {
        expect(account).toMatchObject({ projectId: project.id, role: 'ROBOT' });
        expect(Object.keys(account).sort()).toEqual(['id', 'projectId', 'username', 'displayName', 'description', 'role', 'avatarUrl', 'avatarColor', 'roleType', 'roleId', 'roleInfo', 'capabilities'].sort());
        ids.push(account.id);
      }
    }
    expect(new Set(ids).size).toBe(30); expect(ids).toEqual([...ids].sort());
    const repeated = await request(app).get('/api/collaboration/accounts?page=2').set('Authorization', agentAuth).expect(200);
    expect(repeated.body.accounts.map((account: { id: string }) => account.id)).toEqual(ids.slice(10, 20));
  });

  it('searches all eligible accounts before pagination by username, nickname and description, with literal keyword matching', async () => {
    const { app, store, project, agentAuth } = fixture();
    let match = '';
    for (let index = 0; index < 22; index++) {
      const created = store.createAccount({ projectId: project.id, username: `search-page-${index}`, displayName: `账号 ${index}`, description: index === 21 ? '稀有补货职责' : '', role: 'ROBOT' });
      if (index === 21) { match = created.account.id; store.updateAccount(match, project.id, { displayName: '最后一个分页账号' }); }
    }
    for (const keyword of ['SEARCH-PAGE-21', '最后一个分页账号', '稀有补货职责']) {
      const response = await request(app).get('/api/collaboration/accounts').query({ keyword, page: 9, pageSize: 2 }).set('Authorization', agentAuth).expect(200);
      expect(response.body.pagination).toEqual({ page: 1, pageSize: 2, total: 1, totalPages: 1 });
      expect(response.body.accounts.map((account: { id: string }) => account.id)).toEqual([match]);
    }
    for (const keyword of ['%_', "' OR 1=1 --"]) {
      const response = await request(app).get('/api/collaboration/accounts').query({ keyword }).set('Authorization', agentAuth).expect(200);
      expect(response.body.accounts).toEqual([]); expect(response.body.pagination.total).toBe(0);
    }
  });

  it('paginates transfer candidates after applying scope, state, exclusions and optional role filtering', async () => {
    const { app, store, project, aiCreate, agent, agentAuth, target, observer, ai } = fixture();
    for (let index = 0; index < 21; index++) store.createAccount({ projectId: project.id, username: `route-page-${index}`, displayName: `目标 ${index}`, description: '大列表转单目标', role: 'ROBOT' });
    const inactive = store.createAccount({ projectId: project.id, username: 'inactive-page', displayName: '大列表转单目标', role: 'ROBOT' }).account;
    store.updateAccount(inactive.id, project.id, { status: 'DISABLED' });
    const deleted = store.createAccount({ projectId: project.id, username: 'deleted-page', displayName: '大列表转单目标', role: 'ROBOT' }).account;
    store.deleteAccount(deleted.id, project.id);
    const created = await aiCreate(agent.id).expect(201); const path = `/api/tickets/${created.body.ticket.id}`;
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth).expect(200);
    const result = await request(app).get(`${path}/transfer-targets`).query({ page: 2, pageSize: 10 }).set('Authorization', agentAuth).expect(200);
    expect(result.body.pagination).toEqual({ page: 2, pageSize: 10, total: 23, totalPages: 3 }); expect(result.body.accounts).toHaveLength(10);
    for (const id of [agent.id, ai.account.id, inactive.id, deleted.id]) expect(result.body.accounts.some((account: { id: string }) => account.id === id)).toBe(false);
    const human = await request(app).get(`${path}/transfer-targets?role=AGENT`).set('Authorization', agentAuth).expect(200);
    expect(human.body.pagination.total).toBe(1); expect(human.body.accounts[0].id).toBe(observer.id);
    const searched = await request(app).get(`${path}/transfer-targets`).query({ keyword: '大列表转单目标', role: 'ROBOT', page: 3 }).set('Authorization', agentAuth).expect(200);
    expect(searched.body.pagination).toEqual({ page: 3, pageSize: 10, total: 21, totalPages: 3 }); expect(searched.body.accounts).toHaveLength(1);
    const existing = await request(app).get(`${path}/transfer-targets`).query({ keyword: target.account.username }).set('Authorization', agentAuth).expect(200);
    expect(existing.body.accounts.map((account: { id: string }) => account.id)).toEqual([target.account.id]);
  });

  it.each(['create', 'transfer'] as const)('clamps %s pages after account removal and returns a consistent empty page', async mode => {
    const { app, store, project, agent, agentAuth, aiCreate } = fixture();
    const added = Array.from({ length: 12 }, (_, index) => store.createAccount({ projectId: project.id, username: `removed-page-${index}`, displayName: `删除 ${index}`, role: 'ROBOT' }).account);
    const created = await aiCreate(agent.id).expect(201);
    await request(app).post(`/api/tickets/${created.body.ticket.id}/accept`).set('Authorization', agentAuth).expect(200);
    const path = mode === 'create' ? '/api/collaboration/accounts' : `/api/tickets/${created.body.ticket.id}/transfer-targets`;
    const before = await request(app).get(path).query({ page: 2 }).set('Authorization', agentAuth).expect(200);
    expect(before.body.pagination.page).toBe(2);
    for (const account of added) store.deleteAccount(account.id, project.id);
    const after = await request(app).get(path).query({ page: 2 }).set('Authorization', agentAuth).expect(200);
    expect(after.body.pagination).toEqual({ page: 1, pageSize: 10, total: 2, totalPages: 1 }); expect(after.body.accounts).toHaveLength(2);
    const empty = await request(app).get(path).query({ keyword: '不存在的目录结果', page: 999 }).set('Authorization', agentAuth).expect(200);
    expect(empty.body.pagination).toEqual({ page: 1, pageSize: 10, total: 0, totalPages: 1 }); expect(empty.body.accounts).toEqual([]);
  });

  it('validates page limits and retains project, role and authentication boundaries', async () => {
    const { app, project, other, agent, agentAuth, adminAuth, aiCreate } = fixture();
    const created = await aiCreate(agent.id).expect(201); const transferPath = `/api/tickets/${created.body.ticket.id}/transfer-targets`;
    await request(app).post(`/api/tickets/${created.body.ticket.id}/accept`).set('Authorization', agentAuth).expect(200);
    for (const path of ['/api/collaboration/accounts', transferPath]) {
      for (const query of [{ page: 0 }, { page: 1.5 }, { page: 'bad' }, { pageSize: 0 }, { pageSize: 51 }, { keyword: '长'.repeat(201) }]) {
        await request(app).get(path).query(query).set('Authorization', agentAuth).expect(400);
      }
      await request(app).get(path).expect(401);
    }
    await request(app).get('/api/collaboration/accounts').query({ projectId: other.id }).set('Authorization', agentAuth).expect(403);
    await request(app).get('/api/collaboration/accounts?role=AGENT').set('Authorization', agentAuth).expect(400);
    await request(app).get('/api/collaboration/accounts').set('Authorization', adminAuth).expect(400);
    const scoped = await request(app).get('/api/collaboration/accounts').query({ projectId: project.id, pageSize: 1 }).set('Authorization', adminAuth).expect(200);
    expect(scoped.body.accounts).toHaveLength(1); expect(scoped.body.pagination.total).toBe(2);
  });
});

describe('directed collaboration', () => {
  it('allows people to initiate only CHAT tickets to a same-project AI and starts processing immediately', async () => {
    const { app, store, project, other, target, agent, observer, agentAuth, observerToken, outsider, adminAuth, humanCreate } = fixture();
    const created = await humanCreate().expect(201);
    const id = String(created.body.ticket.id);
    expect(created.body.ticket).toMatchObject({ type: 'CHAT', status: 'PROCESSING', initiatorId: agent.id, targetAccountId: target.account.id, assigneeId: target.account.id, robotId: target.account.id, waitingExpiresAt: null });
    expect(created.body.ticket.acceptedAt).toBeTruthy(); expect(created.body.ticket.expiresAt).toBeTruthy();
    expect(created.body.message).toMatchObject({ senderId: agent.id, senderType: 'AGENT' });
    const list = await request(app).get('/api/tickets?scope=processing').set('Authorization', agentAuth).expect(200);
    expect(list.body.tickets[0]).toMatchObject({ id, initiatorName: agent.displayName, targetName: target.account.displayName });
    await request(app).get(`/api/tickets/${id}`).set('Authorization', `Bearer ${observerToken}`).expect(403);
    await request(app).post(`/api/tickets/${id}/messages`).set('Authorization', agentAuth).send({ content: '补充：检查主仓' }).expect(201);
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).send({ content: '主仓库存 100 件' }).expect(201);
    const history = await request(app).get(`/api/tickets/${id}`).set('Authorization', agentAuth).expect(200);
    expect(history.body.messages.map((item: { senderType: string }) => item.senderType)).toEqual(['AGENT', 'AGENT', 'ROBOT']);
    await request(app).post(`/api/tickets/${id}/close`).set('Authorization', agentAuth).expect(200);
    expect(store.getTicket(id)?.status).toBe('CLOSED_MANUAL');
    const body = { title: '非法发起', content: '测试', targetAccountId: target.account.id };
    await request(app).post('/api/tickets').set('Authorization', agentAuth).send({ ...body, type: 'APPROVAL', options: ['允许', '拒绝'] }).expect(400);
    await request(app).post('/api/tickets').set('Authorization', agentAuth).send({ ...body, targetAccountId: observer.id }).expect(409);
    await request(app).post('/api/tickets').set('Authorization', agentAuth).send({ ...body, targetAccountId: outsider.account.id }).expect(409);
    await request(app).post('/api/tickets').set('Authorization', agentAuth).send({ ...body, projectId: other.id }).expect(403);
    await request(app).post('/api/tickets').set('Authorization', adminAuth).send({ ...body, projectId: project.id }).expect(201);
  });

  it('restricts AI-to-human tickets to the designated agent while preserving untargeted public queues', async () => {
    const { app, project, ai, agent, agentAuth, observerToken, aiCreate } = fixture();
    for (const type of ['CHAT', 'APPROVAL'] as const) {
      const created = await aiCreate(agent.id, type).expect(201); const id = created.body.ticket.id as string;
      expect(created.body.ticket).toMatchObject({ status: 'WAITING', targetAccountId: agent.id, assigneeId: agent.id, transferred: false, initiatorId: ai.account.id });
      const hidden = await request(app).get('/api/tickets?scope=waiting').set('Authorization', `Bearer ${observerToken}`).expect(200);
      expect(hidden.body.tickets.some((ticket: { id: string }) => ticket.id === id)).toBe(false);
      await request(app).post(`/api/tickets/${id}/accept`).set('Authorization', `Bearer ${observerToken}`).expect(409);
      await request(app).post(`/api/tickets/${id}/accept`).set('Authorization', agentAuth).expect(200);
      if (type === 'APPROVAL') await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth).send({ option: '允许' }).expect(200);
      else await request(app).post(`/api/tickets/${id}/messages`).set('Authorization', agentAuth).send({ content: '人工答复' }).expect(201);
    }
    const publicTicket = await aiCreate().expect(201);
    expect(publicTicket.body.ticket).toMatchObject({ status: 'WAITING', targetAccountId: null, assigneeId: null });
    await request(app).post(`/api/tickets/${publicTicket.body.ticket.id}/accept`).set('Authorization', `Bearer ${observerToken}`).expect(200);
    expect(publicTicket.body.ticket.projectId).toBe(project.id);
  });

  it('lets AI peers query both directions, exchange CHAT messages and close with a required explanation', async () => {
    const { app, target, ai, outsider, aiCreate } = fixture();
    const created = await aiCreate(target.account.id).expect(201); const id = created.body.ticket.id as string;
    expect(created.body.ticket).toMatchObject({ status: 'PROCESSING', initiatorId: ai.account.id, targetAccountId: target.account.id });
    const incoming = await request(app).get('/api/ai/tickets?direction=incoming&status=PROCESSING&pageSize=1').set('x-api-key', target.apiKey!).expect(200);
    expect(incoming.body.tickets[0].id).toBe(id); expect(incoming.body.pagination.total).toBe(1);
    const outgoing = await request(app).get('/api/ai/tickets?direction=outgoing').set('x-api-key', ai.apiKey!).expect(200);
    expect(outgoing.body.tickets[0].id).toBe(id);
    const hidden = await request(app).get('/api/ai/tickets').set('x-api-key', outsider.apiKey!).expect(200);
    expect(hidden.body.pagination.total).toBe(0);
    for (const key of [ai.apiKey, target.apiKey]) await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', key!).send({ content: 'AI 协作答复' }).expect(201);
    await request(app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', outsider.apiKey!).expect(403);
    await request(app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', target.apiKey!).send({}).expect(400);
    await request(app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', target.apiKey!).send({ message: '库存已核验，完成协作' }).expect(200);
    const repeated = await request(app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', ai.apiKey!).send({ message: '已获知' }).expect(200);
    expect(repeated.body.alreadyClosed).toBe(true);
    const history = await request(app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', ai.apiKey!).expect(200);
    expect(history.body.messages.at(-1).content).toBe('库存已核验，完成协作');
  });

  it('paginates incoming AI tickets, preserves message dates and enforces peer authorization for replies and close', async () => {
    const { app, store, target, outsider, aiCreate } = fixture();
    const created = [];
    for (let index = 0; index < 3; index++) created.push((await aiCreate(target.account.id).expect(201)).body.ticket);
    const page = await request(app).get('/api/ai/tickets?direction=incoming&page=99&pageSize=2').set('x-api-key', target.apiKey!).expect(200);
    expect(page.body.pagination).toMatchObject({ page: 2, pageSize: 2, total: 3, totalPages: 2 });
    expect(page.body.tickets).toHaveLength(1);
    const id = created[0].id as string; const expires = store.getTicket(id)!.expiresAt!;
    for (const [action, body] of [['messages', { content: '越权' }], ['close', { message: '越权' }], ['decision', { option: '允许' }]] as const) {
      await request(app).post(`/api/ai/tickets/${id}/${action}`).set('x-api-key', outsider.apiKey!).send(body).expect(403);
    }
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).send({ content: '处理进展' }).expect(201);
    expect(new Date(store.getTicket(id)!.expiresAt!).getTime()).toBeGreaterThanOrEqual(new Date(expires).getTime());
  });

  it('allows only the receiving AI to decide APPROVAL tickets and records a robot decision message', async () => {
    const { app, store, ai, target, aiCreate } = fixture();
    const created = await aiCreate(target.account.id, 'APPROVAL').expect(201); const id = created.body.ticket.id as string;
    await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', ai.apiKey!).send({ option: '允许' }).expect(403);
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).send({ content: '不能替代审批' }).expect(409);
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', ai.apiKey!).send({ content: '补充审批依据' }).expect(201);
    await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', target.apiKey!).send({ option: '其他' }).expect(409);
    const decision = await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', target.apiKey!).send({ option: '其他', input: '请分批补货' }).expect(200);
    expect(decision.body.ticket.decision).toMatchObject({ option: '其他', input: '请分批补货', agentId: target.account.id });
    expect(decision.body.message.senderType).toBe('ROBOT'); expect(decision.body.ticket.status).toBe('CLOSED_MANUAL');
    const events = store.db.prepare('SELECT event_type FROM outbox_events WHERE ticket_id = ? ORDER BY rowid DESC LIMIT 3').all(id).map(row => row.event_type);
    expect(events).toEqual(['ticket.closed.manual', 'ticket.approval.completed', 'ticket.message.robot']);
    await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', target.apiKey!).send({ option: '允许' }).expect(409);
  });

  it('rejects self, other-project, inactive, deleted and administrator recipients', async () => {
    const { store, project, ai, target, outsider, admin, aiCreate } = fixture();
    for (const id of [ai.account.id, outsider.account.id, admin.id, 'dcbf44fb-3767-4d3e-adc1-ea6c403405ce']) await aiCreate(id).expect(409);
    store.updateAccount(target.account.id, project.id, { status: 'DISABLED' }); await aiCreate(target.account.id).expect(409);
    store.deleteAccount(target.account.id, project.id); await aiCreate(target.account.id).expect(409);
    expect(store.listTickets({ projectId: project.id })).toEqual([]);
  });

  it('applies the AI creation limit only to tickets initiated by that AI and times out direct processing', async () => {
    const { app, store, project, target, agentAuth, aiCreate, humanCreate } = fixture();
    store.updateProject(project.id, { maxOpenTicketsPerAi: 1 });
    const firstHuman = await humanCreate().expect(201); await humanCreate().expect(201);
    await aiCreate(target.account.id).expect(201); await aiCreate(target.account.id).expect(409);
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', target.apiKey!).send({ title: '接收 AI 自己的任务', content: '仍有创建额度' }).expect(201);
    const id = firstHuman.body.ticket.id as string;
    store.db.prepare('UPDATE tickets SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', id);
    expect(store.closeExpiredTickets().some(ticket => ticket.id === id)).toBe(true);
    await request(app).post(`/api/tickets/${id}/messages`).set('Authorization', agentAuth).send({ content: '超时后不能回复' }).expect(409);
  });

  it('matches AI-specific webhooks for both participants and preserves the initial human message', async () => {
    const { store, project, ai, target, agent, aiCreate, humanCreate } = fixture();
    const hooks = [ai.account.id, target.account.id, null].map((robotId, index) => store.createWebhook({ projectId: project.id, robotId,
      name: `参与方 ${index}`, url: 'https://example.com/webhook', eventTypes: ['ticket.created', 'ticket.processing'], timeoutSeconds: 5, maxRetries: 0, signingSecretEncrypted: encryptSigningSecret(createSigningSecret()) }));
    const created = await aiCreate(target.account.id).expect(201);
    for (const hook of hooks) expect(store.listWebhookDeliveries(hook.id).filter(delivery => delivery.ticketId === created.body.ticket.id)).toHaveLength(2);
    const human = await humanCreate().expect(201);
    const delivery = store.listWebhookDeliveries(hooks[1]!.id).find(item => item.ticketId === human.body.ticket.id && item.eventType === 'ticket.created')!;
    expect(store.getWebhookDeliveryContext(delivery.id)?.event.payload.message).toMatchObject({ senderType: 'AGENT', senderId: agent.id });
  });

  it('sends AI replies live to the human initiator while keeping directed creation private from other agents', async () => {
    const { app, httpServer, agentAuth, observerToken, target, humanCreate } = fixture();
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address(); if (!address || typeof address === 'string') throw new Error('No server port');
    const url = `http://127.0.0.1:${address.port}`; const sockets: Socket[] = [];
    cleanups.push(() => { for (const socket of sockets) socket.disconnect(); });
    const event = <T>(socket: Socket, name: string) => new Promise<T>((resolve, reject) => {
      const onEvent = (data: T) => { clearTimeout(timer); resolve(data); };
      const timer = setTimeout(() => { socket.off(name, onEvent); reject(new Error(`Missing event ${name}`)); }, 2500); socket.once(name, onEvent);
    });
    async function open(token: string) { const socket = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false, autoConnect: false }); sockets.push(socket); const ready = event(socket, 'connect'); socket.connect(); await ready; return socket; }
    const human = await open(agentAuth.slice(7)); const observer = await open(observerToken); const leaks: unknown[] = [];
    observer.on('ticket.created', data => leaks.push(data)); observer.on('message.created', data => leaks.push(data));
    observer.on('ticket.closed', data => leaks.push(data));
    const incoming = event<{ id: string }>(human, 'ticket.created'); const created = await humanCreate().expect(201);
    expect((await incoming).id).toBe(created.body.ticket.id);
    const reply = event<{ message: { content: string } }>(human, 'message.created');
    await request(app).post(`/api/ai/tickets/${created.body.ticket.id}/messages`).set('x-api-key', target.apiKey!).send({ content: '已查询主仓库存' }).expect(201);
    expect((await reply).message.content).toBe('已查询主仓库存'); expect(leaks).toEqual([]);
    const closed = event(human, 'ticket.closed');
    await request(app).post(`/api/ai/tickets/${created.body.ticket.id}/close`).set('x-api-key', target.apiKey!).send({ message: '本次查询完成' }).expect(200);
    await closed;
    expect(leaks).toEqual([]);
  });
});

describe('directed ticket routing', () => {
  it('clears designation on release and keeps a later transfer distinct after the recipient starts processing', async () => {
    const { app, store, aiCreate, agent, agentAuth, observer, observerToken } = fixture();
    const created = await aiCreate(agent.id).expect(201); const path = `/api/tickets/${created.body.ticket.id}`;
    for (const scope of ['all', 'waiting']) {
      const page = await request(app).get('/api/tickets').query({ scope }).set('Authorization', agentAuth).expect(200);
      expect(page.body.tickets[0]).toMatchObject({ targetAccountId: agent.id, transferred: false });
    }
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth).expect(200);
    await request(app).post(`${path}/messages`).set('Authorization', agentAuth).send({ content: '指定成员已排查' }).expect(201);
    const released = await request(app).post(`${path}/release`).set('Authorization', agentAuth).expect(200);
    expect(released.body.ticket).toMatchObject({ status: 'WAITING', targetAccountId: null, assigneeId: null, transferred: false });
    for (const scope of ['all', 'waiting']) {
      const page = await request(app).get('/api/tickets').query({ scope }).set('Authorization', `Bearer ${observerToken}`).expect(200);
      expect(page.body.tickets[0]).toMatchObject({ id: created.body.ticket.id, targetAccountId: null, targetName: null, transferred: false });
    }
    await request(app).post(`${path}/accept`).set('Authorization', `Bearer ${observerToken}`).expect(200);
    const routed = await request(app).post(`${path}/transfer`).set('Authorization', `Bearer ${observerToken}`).send({ targetAccountId: agent.id }).expect(200);
    expect(routed.body.ticket).toMatchObject({ status: 'WAITING', targetAccountId: agent.id, assigneeId: agent.id, transferred: true });
    await request(app).post(`${path}/accept`).set('Authorization', `Bearer ${observerToken}`).expect(409);
    const accepted = await request(app).post(`${path}/accept`).set('Authorization', agentAuth).expect(200);
    expect(accepted.body.ticket).toMatchObject({ status: 'PROCESSING', transferred: true, targetAccountId: agent.id });
    const history = await request(app).get(path).set('Authorization', agentAuth).expect(200);
    expect(history.body.messages.map((message: { content: string }) => message.content)).toContain('指定成员已排查');
    expect(history.body.messages.map((message: { content: string }) => message.content)).toContain(`${observer.displayName} 将工单转交给 ${agent.displayName}`);
    await request(app).post(`${path}/release`).set('Authorization', agentAuth).expect(200);
    expect(store.getTicket(created.body.ticket.id)).toMatchObject({ targetAccountId: null, transferred: false });
  });

  it('lists only valid same-project transfer targets and rejects invalid or unauthorized changes without mutating the ticket', async () => {
    const { app, store, project, other, ai, target, agent, agentAuth, observer, observerToken, admin, adminAuth, outsider, aiCreate } = fixture();
    const inactive = store.createAccount({ projectId: project.id, username: 'inactive-target', displayName: '停用 AI', role: 'ROBOT' }).account;
    store.updateAccount(inactive.id, project.id, { status: 'DISABLED' });
    const deleted = store.createAccount({ projectId: project.id, username: 'deleted-target', displayName: '已删除 AI', role: 'ROBOT' }).account;
    store.deleteAccount(deleted.id, project.id);
    const outsideHuman = store.createAccount({ projectId: other.id, username: 'outside-human', displayName: '其他项目成员', role: 'AGENT', password: 'password' }).account;
    const created = await aiCreate(agent.id).expect(201); const path = `/api/tickets/${created.body.ticket.id}`;
    await request(app).get(`${path}/transfer-targets`).set('Authorization', agentAuth).expect(409);
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth).expect(200);
    const targets = await request(app).get(`${path}/transfer-targets`).set('Authorization', agentAuth).expect(200);
    expect(targets.body.accounts.map((account: { id: string }) => account.id).sort()).toEqual([target.account.id, observer.id].sort());
    for (const account of targets.body.accounts) expect(Object.keys(account).sort()).toEqual(['id', 'username', 'displayName', 'description', 'role', 'avatarUrl', 'avatarColor', 'roleType', 'roleId', 'roleInfo', 'capabilities'].sort());
    await request(app).get(`${path}/transfer-targets`).expect(401);
    await request(app).get(`${path}/transfer-targets`).set('Authorization', `Bearer ${observerToken}`).expect(403);
    await request(app).get(`${path}/transfer-targets`).set('Authorization', adminAuth).expect(409);
    const before = store.getTicket(created.body.ticket.id);
    for (const id of [agent.id, ai.account.id, admin.id, inactive.id, deleted.id, outsider.account.id, outsideHuman.id, '00000000-0000-4000-8000-000000000000']) {
      const rejected = await request(app).post(`${path}/transfer`).set('Authorization', agentAuth).send({ targetAccountId: id }).expect(400);
      expect(rejected.body.code).toBe('INVALID_TRANSFER_TARGET');
    }
    for (const body of [{}, { targetAccountId: target.account.id, agentId: observer.id }]) {
      await request(app).post(`${path}/transfer`).set('Authorization', agentAuth).send(body).expect(400);
    }
    await request(app).post(`${path}/transfer`).set('Authorization', `Bearer ${observerToken}`).send({ targetAccountId: target.account.id }).expect(403);
    expect(store.getTicket(created.body.ticket.id)).toEqual(before);
  });

  it.each(['CHAT', 'APPROVAL'] as const)('transfers %s to AI in processing with full context and notifies both AI webhooks exactly once per event', async type => {
    const { app, store, project, ai, target, agent, agentAuth, observerToken, aiCreate } = fixture();
    const hooks = [ai.account.id, target.account.id, null].map((robotId, index) => store.createWebhook({ projectId: project.id, robotId,
      name: `流转订阅 ${index}`, url: 'https://example.com/hook', eventTypes: ['ticket.transferred', 'ticket.processing'], timeoutSeconds: 5, maxRetries: 0, signingSecretEncrypted: encryptSigningSecret(createSigningSecret()) }));
    const created = await aiCreate(agent.id, type).expect(201); const id = created.body.ticket.id; const path = `/api/tickets/${id}`;
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth).expect(200);
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', ai.apiKey!).send({ content: '补充：请核对主仓' }).expect(201);
    const routed = await request(app).post(`${path}/transfer`).set('Authorization', agentAuth).send({ targetAccountId: target.account.id }).expect(200);
    expect(routed.body.ticket).toMatchObject({ status: 'PROCESSING', initiatorId: ai.account.id, targetAccountId: target.account.id, assigneeId: target.account.id, transferred: true, type, waitingExpiresAt: null });
    expect(Date.parse(routed.body.ticket.expiresAt) - Date.parse(routed.body.ticket.acceptedAt)).toBe(20 * 60000);
    const inbox = await request(app).get('/api/ai/tickets?direction=incoming&status=PROCESSING').set('x-api-key', target.apiKey!).expect(200);
    expect(inbox.body.tickets[0]).toMatchObject({ id, transferred: true, initiatorName: ai.account.displayName, targetName: target.account.displayName });
    const history = await request(app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).expect(200);
    expect(history.body.messages.map((message: { content: string }) => message.content)).toEqual(['请协助检查库存', '补充：请核对主仓', `${agent.displayName} 将工单转交给 ${target.account.displayName}`]);
    for (const token of [agentAuth, `Bearer ${observerToken}`]) await request(app).post(`${path}/messages`).set('Authorization', token).send({ content: '不再是处理人' }).expect(403);
    await request(app).post(`${path}/transfer`).set('Authorization', agentAuth).send({ targetAccountId: target.account.id }).expect(403);
    for (const hook of hooks) {
      const events = store.listWebhookDeliveries(hook.id).filter(delivery => delivery.ticketId === id);
      expect(events.filter(event => event.eventType === 'ticket.transferred')).toHaveLength(1);
      expect(events.filter(event => event.eventType === 'ticket.processing')).toHaveLength(hook.robotId === target.account.id ? 1 : 2);
    }
    if (type === 'CHAT') {
      await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).send({ content: '主仓已核对' }).expect(201);
      await request(app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', target.apiKey!).send({ message: '查询完成' }).expect(200);
    } else {
      await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', ai.apiKey!).send({ option: '允许' }).expect(403);
      const decision = await request(app).post(`/api/ai/tickets/${id}/decision`).set('x-api-key', target.apiKey!).send({ option: '其他', input: '完成库存核验后允许执行' }).expect(200);
      expect(decision.body.ticket.decision.agentId).toBe(target.account.id);
    }
    expect(store.getTicket(id)?.status).toBe('CLOSED_MANUAL');
  });

  it('sends AI transfer updates to the former operator without leaking the new conversation to another agent', async () => {
    const { app, httpServer, agentAuth, observerToken, agent, target, aiCreate } = fixture();
    const created = await aiCreate(agent.id).expect(201); const id = created.body.ticket.id;
    await request(app).post(`/api/tickets/${id}/accept`).set('Authorization', agentAuth).expect(200);
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address(); if (!address || typeof address === 'string') throw new Error('No port');
    const url = `http://127.0.0.1:${address.port}`;
    const sockets: Socket[] = []; cleanups.push(() => { for (const socket of sockets) socket.disconnect(); });
    function next<T>(socket: Socket, name: string) { return new Promise<T>((resolve, reject) => {
      const receive = (value: T) => { clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { socket.off(name, receive); reject(new Error(`Missing ${name}`)); }, 2500); socket.once(name, receive);
    }); }
    async function open(token: string) { const socket = connect(url, { auth: { token }, transports: ['websocket'], reconnection: false, autoConnect: false }); sockets.push(socket); const ready = next(socket, 'connect'); socket.connect(); await ready; return socket; }
    const former = await open(agentAuth.slice(7)); const observer = await open(observerToken); const leaks: unknown[] = [];
    observer.on('ticket.updated', data => leaks.push(data)); observer.on('message.created', data => leaks.push(data));
    const updated = next<{ id: string; status: string; transferred: boolean }>(former, 'ticket.updated');
    await request(app).post(`/api/tickets/${id}/transfer`).set('Authorization', agentAuth).send({ targetAccountId: target.account.id }).expect(200);
    expect(await updated).toMatchObject({ id, status: 'PROCESSING', transferred: true });
    await request(app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', target.apiKey!).send({ content: 'AI 已收到转单' }).expect(201);
    expect(leaks).toEqual([]);
  });
});

describe('legacy ticket migration', () => {
  it('restores accepted transfer markers from routing history without marking released or originally directed tickets', () => {
    const directory = mkdtempSync(join(tmpdir(), 'transfer-migration-')); cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'old.sqlite'); const before = new Store(path);
    const project = before.createProject({ name: '迁移项目', idleTimeoutMinutes: 20 });
    const ai = before.createAccount({ projectId: project.id, username: 'routing-ai', displayName: 'AI', role: 'ROBOT' }).account;
    const agents = ['source', 'target'].map(name => before.createAccount({ projectId: project.id, username: name, displayName: name, role: 'AGENT', password: 'password' }).account);
    const tickets = [0, 1, 2].map(index => before.createTicket({ projectId: project.id, robotId: ai.id, targetAccountId: agents[0]!.id, title: `迁移 ${index}`, content: '原始内容' }).ticket);
    for (const ticket of tickets.slice(0, 2)) {
      before.acceptTicket(ticket.id, agents[0]!.id); before.routeTicket(ticket.id, agents[0]!, agents[1]!); before.acceptTicket(ticket.id, agents[1]!.id);
    }
    before.routeTicket(tickets[1]!.id, agents[1]!, null);
    before.db.prepare('UPDATE tickets SET transferred = 0 WHERE id = ?').run(tickets[0]!.id); before.db.close();
    const after = new Store(path);
    expect(after.getTicket(tickets[0]!.id)).toMatchObject({ status: 'PROCESSING', transferred: true, targetAccountId: agents[1]!.id });
    expect(after.getTicket(tickets[1]!.id)).toMatchObject({ status: 'WAITING', transferred: false, targetAccountId: null });
    expect(after.getTicket(tickets[2]!.id)).toMatchObject({ status: 'WAITING', transferred: false, targetAccountId: agents[0]!.id });
    expect(after.listMessages(tickets[0]!.id)).toHaveLength(2); after.db.close();
  });

  it('backfills the original AI as initiator without changing account credentials or existing conversations', () => {
    const directory = mkdtempSync(join(tmpdir(), 'collaboration-migration-')); cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'old.sqlite'); const before = new Store(path);
    before.initializeAdministrator({ username: 'migration-admin', password: 'admin-password' });
    const project = before.createProject({ name: '旧项目', idleTimeoutMinutes: 20 });
    const robot = before.createAccount({ projectId: project.id, username: 'legacy-ai', displayName: '原有 AI', role: 'ROBOT' });
    const created = before.createTicket({ projectId: project.id, robotId: robot.account.id, title: '旧工单', content: '原消息' });
    before.db.exec('DROP INDEX idx_tickets_initiator_status; DROP INDEX idx_tickets_target_status; ALTER TABLE tickets DROP COLUMN initiator_id; ALTER TABLE tickets DROP COLUMN target_account_id; ALTER TABLE accounts DROP COLUMN description;');
    before.db.close();
    const after = new Store(path);
    expect(after.getTicket(created.ticket.id)).toMatchObject({ initiatorId: robot.account.id, targetAccountId: null, status: 'WAITING' });
    expect(after.robotByApiKey(robot.apiKey!)?.description).toBe('');
    expect(after.listMessages(created.ticket.id)[0]?.content).toBe('原消息');
    expect(after.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    after.db.close();
  });
});
