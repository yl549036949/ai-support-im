import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';
import { totpCode } from './totp.js';

afterEach(() => vi.restoreAllMocks());

async function fixture() {
  const store = new Store(':memory:'); seedTestData(store);
  const application = createApplication({ store, im: new MockImGateway() });
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agents = accounts.filter(account => account.role === 'AGENT');
  async function login(username: string, password = '123456') {
    const result = await request(application.app).post('/api/auth/login').send({ username, password }).expect(200);
    return `Bearer ${String(result.body.token)}`;
  }
  const admin = await login('admin', 'admin123');
  const agentAuth = await Promise.all(agents.map(agent => login(agent.username)));
  return { ...application, project, robot, agents, admin, agentAuth, login };
}

describe('project rules and approval tickets', () => {
  it('enforces an atomic per-AI open ticket limit and preserves limits when editing a project name', async () => {
    const { app, store, project, admin, agents } = await fixture();
    await request(app).patch(`/api/projects/${project.id}`).set('Authorization', admin)
      .send({ maxOpenTicketsPerAi: 1, waitingTimeoutMinutes: 5 }).expect(200);
    await request(app).patch(`/api/projects/${project.id}`).set('Authorization', admin).send({ name: '规则项目' }).expect(200);
    expect(store.getProject(project.id)).toMatchObject({ maxOpenTicketsPerAi: 1, waitingTimeoutMinutes: 5 });
    const results = await Promise.all([1, 2].map(index => request(app).post(`/api/ai/projects/${project.id}/tickets`)
      .set('x-api-key', 'demo-ai-key').send({ title: `工单${index}`, content: '求助' })));
    expect(results.map(result => result.status).sort()).toEqual([201, 409]);
    expect(results.find(result => result.status === 409)?.body.code).toBe('AI_TICKET_LIMIT');
    const ticketId = String(results.find(result => result.status === 201)!.body.ticket.id);
    store.acceptTicket(ticketId, agents[0]!.id, 'group');
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key').send({ title: '仍超限', content: '处理中也计入' }).expect(409);
    await request(app).post(`/api/ai/tickets/${ticketId}/close`).set('x-api-key', 'demo-ai-key').send({ message: '已解决' }).expect(200);
    await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key').send({ title: '新工单', content: '已释放额度' }).expect(201);
  });

  it('expires waiting tickets separately from processing inactivity and recovers quota', async () => {
    const { store, project, robot, agents } = await fixture();
    store.updateProject(project.id, { waitingTimeoutMinutes: 1, maxOpenTicketsPerAi: 2 });
    const first = store.createTicket({ projectId: project.id, robotId: robot.id, title: '待处理', content: '等待' }).ticket;
    const second = store.createTicket({ projectId: project.id, robotId: robot.id, title: '处理中', content: '继续' }).ticket;
    store.acceptTicket(second.id, agents[0]!.id, 'group');
    store.db.prepare('UPDATE tickets SET waiting_expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', first.id);
    expect(store.acceptTicket(first.id, agents[0]!.id, 'group')).toBeNull();
    expect(store.closeExpiredTickets()).toEqual([expect.objectContaining({ id: first.id, closeReason: '待处理超时自动结束' })]);
    expect(store.getTicket(second.id)?.status).toBe('PROCESSING');
    expect(store.createTicket({ projectId: project.id, robotId: robot.id, title: '额度已恢复', content: '继续' }).ticket.status).toBe('WAITING');
  });

  it('requires a choice, rejects text on ordinary choices and records the result atomically', async () => {
    const { app, store, project, agentAuth } = await fixture();
    const created = await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key')
      .send({ title: '是否发布', content: '测试全部通过，是否允许发布？', type: 'APPROVAL', options: ['允许发布', '暂不发布'] }).expect(201);
    const id = String(created.body.ticket.id);
    expect(created.body.ticket.options).toEqual(['允许发布', '暂不发布', '其他']);
    await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '允许发布' }).expect(409);
    await request(app).post(`/api/tickets/${id}/accept`).set('Authorization', agentAuth[0]!).expect(200);
    await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[1]!).send({ option: '允许发布' }).expect(403);
    await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '伪造选项' }).expect(409);
    await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '允许发布', input: '不能作为补充说明' }).expect(409);
    expect(store.getTicket(id)?.status).toBe('PROCESSING');
    expect(store.listMessages(id).filter(message => message.senderType === 'AGENT')).toHaveLength(0);
    const decision = await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!)
      .send({ option: '允许发布' }).expect(200);
    expect(decision.body.ticket).toMatchObject({ status: 'CLOSED_MANUAL', decision: { option: '允许发布', input: '' } });
    const events = store.db.prepare('SELECT event_type FROM outbox_events WHERE ticket_id = ? ORDER BY sequence').all(id);
    expect(events.map(event => event.event_type)).toContain('ticket.approval.completed');
    await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '暂不发布' }).expect(409);
    expect(store.listMessages(id).filter(message => message.senderType === 'AGENT')).toHaveLength(1);
    const result = await request(app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', 'demo-ai-key').expect(200);
    expect(result.body.ticket.decision).toMatchObject({ option: '允许发布', input: '' });
  });

  it('requires selecting Other before submitting custom content, and requires content for Other', async () => {
    const { app, project, agentAuth } = await fixture();
    for (const options of [undefined, ['相同', '相同'], ['只有一个']]) {
      await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key')
        .send({ title: '审批', content: '测试', type: 'APPROVAL', options }).expect(400);
    }
    const created = await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key')
      .send({ title: '审批', content: '测试', type: 'APPROVAL', options: ['是', '否'] }).expect(201);
    const id = String(created.body.ticket.id);
    await request(app).post(`/api/tickets/${id}/accept`).set('Authorization', agentAuth[0]!).expect(200);
    for (const body of [{}, { input: '改在今晚执行' }, { option: null, input: '改在今晚执行' }, { option: '' }]) {
      await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send(body).expect(400);
    }
    for (const body of [{ option: '其他' }, { option: '其他', input: '   ' }]) {
      await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send(body).expect(409);
    }
    const result = await request(app).post(`/api/tickets/${id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '其他', input: '  改在今晚执行  ' }).expect(200);
    expect(result.body.ticket.decision).toMatchObject({ option: '其他', input: '改在今晚执行' });
    expect(result.body.message.content).toBe('审批结果：其他；改在今晚执行');
  });

  it('always puts Other once at the end, including existing waiting tickets', async () => {
    const { app, store, project, robot, agentAuth } = await fixture();
    const created = await request(app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', 'demo-ai-key')
      .send({ title: '审批', content: '测试', type: 'APPROVAL', options: ['其他', '允许', '拒绝', '其他'] }).expect(201);
    expect(created.body.ticket.options).toEqual(['允许', '拒绝', '其他']);
    const legacy = store.createTicket({ projectId: project.id, robotId: robot.id, title: '旧审批', content: '已有工单', type: 'APPROVAL', options: ['是', '否'] }).ticket;
    store.db.prepare('UPDATE tickets SET options = ? WHERE id = ?').run(JSON.stringify(['是', '否']), legacy.id);
    expect(store.getTicket(legacy.id)?.options).toEqual(['是', '否', '其他']);
    await request(app).post(`/api/tickets/${legacy.id}/accept`).set('Authorization', agentAuth[0]!).expect(200);
    await request(app).post(`/api/tickets/${legacy.id}/decision`).set('Authorization', agentAuth[0]!).send({ option: '其他', input: '旧工单也可选择其他' }).expect(200);
  });
});

describe('transfer and release', () => {
  it('restricts transferred work to its target and preserves all history after release and reassignment', async () => {
    const { app, store, project, robot, agents, agentAuth } = await fixture();
    const third = store.createAccount({ projectId: project.id, role: 'AGENT', username: 'third-agent', displayName: '第三客服', password: '123456' }).account;
    const created = store.createTicket({ projectId: project.id, robotId: robot.id, title: '流转', content: '原始问题' });
    const path = `/api/tickets/${created.ticket.id}`;
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth[0]!).expect(200);
    await request(app).post(`${path}/messages`).set('Authorization', agentAuth[0]!).send({ content: '已完成初步排查' }).expect(201);
    const otherProject = store.createProject({ name: '其他项目', idleTimeoutMinutes: 20 });
    const outsider = store.createAccount({ projectId: otherProject.id, role: 'AGENT', username: 'outsider-agent', displayName: '其他客服', password: '123456' }).account;
    for (const agentId of [agents[0]!.id, outsider.id]) {
      await request(app).post(`${path}/transfer`).set('Authorization', agentAuth[0]!).send({ agentId }).expect(400);
    }
    await request(app).post(`${path}/transfer`).set('Authorization', agentAuth[0]!).send({ agentId: agents[1]!.id }).expect(200);
    expect(store.getTicket(created.ticket.id)).toMatchObject({ status: 'WAITING', transferred: true, assigneeId: agents[1]!.id });
    expect(store.acceptTicket(created.ticket.id, third.id, 'group')).toBeNull();
    const formerList = await request(app).get('/api/tickets?scope=waiting').set('Authorization', agentAuth[0]!).expect(200);
    expect(formerList.body.tickets).toHaveLength(0);
    await request(app).get(path).set('Authorization', agentAuth[0]!).expect(403);
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth[1]!).expect(200);
    await request(app).post(`${path}/release`).set('Authorization', agentAuth[1]!).expect(200);
    expect(store.getTicket(created.ticket.id)).toMatchObject({ status: 'WAITING', transferred: false, assigneeId: null });
    await request(app).post(`${path}/accept`).set('Authorization', agentAuth[0]!).expect(200);
    const history = await request(app).get(path).set('Authorization', agentAuth[0]!).expect(200);
    expect(history.body.messages.map((message: { content: string }) => message.content)).toContain('已完成初步排查');
    expect(history.body.messages.filter((message: { senderType: string }) => message.senderType === 'SYSTEM')).toHaveLength(2);
  });
});

describe('account settings and TOTP', () => {
  it('matches the RFC 6238 SHA-1 vectors', () => {
    const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
    for (const [seconds, expected] of [[59, '94287082'], [1111111109, '07081804'], [1234567890, '89005924'], [2000000000, '69279037']] as const) {
      expect(totpCode(secret, Math.floor(seconds / 30), 8)).toBe(expected);
    }
  });

  it('keeps binding pending until verified, requires a login challenge, and blocks replay', async () => {
    const { app, store, admin } = await fixture();
    await request(app).post('/api/account/totp/setup').send({}).expect(401);
    const setup = await request(app).post('/api/account/totp/setup').set('Authorization', admin).send({}).expect(200);
    expect(setup.body.qrCode).toMatch(/^data:image\/png;base64,/);
    const secret = String(setup.body.secret);
    const adminAccount = store.getAccountByUsername('admin')!;
    expect(adminAccount.totpEnabled).toBe(false);
    const invalidCode = totpCode(secret) === '000000' ? '111111' : '000000';
    await request(app).post('/api/account/totp/bind').set('Authorization', admin).send({ code: invalidCode }).expect(400);
    expect(store.getAccountByUsername('admin')?.totpEnabled).toBe(false);
    const first = await request(app).post('/api/account/totp/bind').set('Authorization', admin)
      .send({ code: totpCode(secret) }).expect(200);
    expect(first.body.account.totpEnabled).toBe(true);
    await request(app).get('/api/auth/me').set('Authorization', admin).expect(401);
    const login = await request(app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' }).expect(200);
    expect(login.body.requiresTotp).toBe(true); expect(login.body.token).toBeUndefined();
    await request(app).post('/api/auth/totp').send({ challengeToken: login.body.challengeToken, code: totpCode(secret) }).expect(401);
    const timestamp = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(timestamp + 60000);
    const completed = await request(app).post('/api/auth/totp').send({ challengeToken: login.body.challengeToken, code: totpCode(secret) }).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${String(completed.body.token)}`).expect(200);
    await request(app).post('/api/auth/totp').send({ challengeToken: login.body.challengeToken, code: totpCode(secret) }).expect(401);
  });

  it('updates administrator passwords, revokes old sessions and keeps all login usernames immutable', async () => {
    const { app, store, admin, agentAuth } = await fixture();
    await request(app).patch('/api/account/settings').set('Authorization', admin).send({ username: 'new-admin' }).expect(403);
    await request(app).patch('/api/account/settings').set('Authorization', admin)
      .send({ username: 'new-admin', currentPassword: 'admin123' }).expect(403);
    expect(store.getAccountByUsername('new-admin')).toBeNull();
    const result = await request(app).patch('/api/account/settings').set('Authorization', admin)
      .send({ password: 'new-password', currentPassword: 'admin123' }).expect(200);
    await request(app).get('/api/auth/me').set('Authorization', admin).expect(401);
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${String(result.body.token)}`).expect(200);
    await request(app).post('/api/auth/login').send({ username: 'admin', password: 'new-password' }).expect(200);
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!).send({ username: 'renamed-agent', currentPassword: '123456' }).expect(403);
    const agent = await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!).send({ displayName: '新昵称' }).expect(200);
    expect(agent.body.account.displayName).toBe('新昵称');
  });

  it('lets agents upload, retain and remove their own avatar without a password while preserving other accounts', async () => {
    const { app, store, agents, agentAuth } = await fixture();
    const avatarUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=';
    const originalOther = store.getAccount(agents[1]!.id);
    const updated = await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!)
      .send({ displayName: '客服新昵称', avatarUrl }).expect(200);
    expect(updated.body.account).toMatchObject({ id: agents[0]!.id, username: agents[0]!.username, displayName: '客服新昵称', avatarUrl, avatarColor: agents[0]!.avatarColor });
    const renamed = await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!).send({ displayName: '只修改昵称' }).expect(200);
    expect(renamed.body.account.avatarUrl).toBe(avatarUrl);
    const me = await request(app).get('/api/auth/me').set('Authorization', agentAuth[0]!).expect(200);
    expect(me.body.account.avatarUrl).toBe(avatarUrl);
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!).send({ id: agents[1]!.id, avatarUrl }).expect(400);
    expect(store.getAccount(agents[1]!.id)).toEqual(originalOther);
    const removed = await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!).send({ avatarUrl: null }).expect(200);
    expect(removed.body.account).toMatchObject({ avatarUrl: null, avatarColor: agents[0]!.avatarColor });
  });

  it('rejects invalid or unauthenticated profile uploads and validates passwords before changing any profile fields', async () => {
    const { app, store, agents, agentAuth, robot } = await fixture();
    const avatarUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=';
    await request(app).patch('/api/account/settings').send({ avatarUrl }).expect(401);
    const robotSession = store.createSession(robot.id);
    await request(app).patch('/api/account/settings').set('Authorization', `Bearer ${robotSession.token}`).send({ avatarUrl }).expect(403);
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!)
      .send({ avatarUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }).expect(400);
    await request(app).patch('/api/account/settings').set('Authorization', agentAuth[0]!)
      .send({ avatarUrl, password: 'new-password', currentPassword: 'incorrect' }).expect(403);
    expect(store.getAccount(agents[0]!.id)?.avatarUrl).toBeNull();
    expect(store.verifyPasswordForAccount(agents[0]!.id, '123456')).toBe(true);
  });

  it('applies TOTP to agent accounts and locks a challenge after five failed attempts', async () => {
    const { app, store, agents, agentAuth } = await fixture();
    const setup = await request(app).post('/api/account/totp/setup').set('Authorization', agentAuth[0]!).send({}).expect(200);
    const secret = String(setup.body.secret);
    const binding = await request(app).post('/api/account/totp/bind').set('Authorization', agentAuth[0]!).send({ code: totpCode(secret) }).expect(200);
    const token = `Bearer ${String(binding.body.token)}`;
    expect(JSON.stringify(binding.body.account)).not.toContain(secret);
    await request(app).patch('/api/account/settings').set('Authorization', token).send({ avatarUrl: null, displayName: '已绑定验证码客服' }).expect(200);
    await request(app).patch('/api/account/settings').set('Authorization', token).send({ currentPassword: '123456', password: 'new-password' }).expect(403);
    const login = await request(app).post('/api/auth/login').send({ username: agents[0]!.username, password: '123456' }).expect(200);
    const invalidCode = totpCode(secret) === '000000' ? '111111' : '000000';
    for (let attempt = 0; attempt < 5; attempt++) {
      await request(app).post('/api/auth/totp').send({ challengeToken: login.body.challengeToken, code: invalidCode }).expect(401);
    }
    const timestamp = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(timestamp + 60000);
    await request(app).post('/api/auth/totp').send({ challengeToken: login.body.challengeToken, code: totpCode(secret) }).expect(401);
    expect(store.getAccount(agents[0]!.id)?.totpEnabled).toBe(true);
  });

  it('stores optional avatars with stable fallback colors and rejects active image formats', async () => {
    const { app, project, admin } = await fixture();
    const avatarUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=';
    const result = await request(app).post(`/api/projects/${project.id}/accounts`).set('Authorization', admin)
      .send({ username: 'avatar-ai', displayName: '头像 AI', role: 'ROBOT', avatarUrl }).expect(201);
    expect(result.body.account.avatarUrl).toBe(avatarUrl);
    expect(result.body.account.avatarColor).toMatch(/^#[0-9A-F]{6}$/);
    await request(app).post(`/api/projects/${project.id}/accounts`).set('Authorization', admin)
      .send({ username: 'bad-avatar', displayName: '无效头像', role: 'ROBOT', avatarUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }).expect(400);
  });

  it('uses the same 200 KiB upload limit as the frontend', async () => {
    const { app, project, admin, agents } = await fixture();
    const bytes = Buffer.alloc(200 * 1024);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes);
    const path = `/api/projects/${project.id}/accounts/${agents[0]!.id}`;
    const avatarUrl = `data:image/png;base64,${bytes.toString('base64')}`;
    await request(app).patch(path).set('Authorization', admin).send({ avatarUrl }).expect(200);
    const overLimit = `data:image/png;base64,${Buffer.concat([bytes, Buffer.from([0])]).toString('base64')}`;
    await request(app).patch(path).set('Authorization', admin).send({ avatarUrl: overLimit }).expect(400);
  });
});
