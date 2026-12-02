import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { MockImGateway } from './openim.js';
import type { Ticket } from './types.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())); });

function fixture() {
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'test-admin', password: 'admin-password' });
  const application = createApplication({ store, im: new MockImGateway() });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const admin = store.getAccountByUsername('test-admin')!;
  const adminToken = store.createSession(admin.id).token;
  const projects = ['项目一', '项目二'].map(name => store.createProject({ name, idleTimeoutMinutes: 20 }));
  const robots = projects.map((project, index) => store.createAccount({ projectId: project.id, username: `ai-${index}`, displayName: `AI ${index}`, role: 'ROBOT' }));
  const agents = projects.map((project, index) => store.createAccount({ projectId: project.id, username: `agent-${index}`, displayName: `客服 ${index}`, role: 'AGENT', password: 'agent-password' }).account);
  const agentTokens = agents.map(agent => store.createSession(agent.id).token);
  const create = (index = 0, type: 'CHAT' | 'APPROVAL' = 'CHAT') => store.createTicket({ projectId: projects[index]!.id,
    robotId: robots[index]!.account.id, title: `${type} 工单`, content: '请人工确认', type, ...(type === 'APPROVAL' ? { options: ['允许', '拒绝'] } : {}) }).ticket;
  return { ...application, admin, adminToken, authorization: `Bearer ${adminToken}`, projects, robots, agents, agentTokens, create };
}

describe('administrator support workbench', () => {
  it('lists available tickets across projects, scopes by project, and keeps ordinary agents within their project', async () => {
    const { app, admin, authorization, projects, agents, agentTokens, create, store } = fixture();
    const first = create(0); const second = create(1);
    const taken = create(0); store.acceptTicket(taken.id, agents[0]!.id, 'taken');
    const all = await request(app).get('/api/tickets?scope=all&pageSize=1').set('Authorization', authorization).expect(200);
    expect(all.body.pagination.total).toBe(2); expect(all.body.tickets).toHaveLength(1);
    const filtered = await request(app).get(`/api/tickets?projectId=${projects[1]!.id}`).set('Authorization', authorization).expect(200);
    expect(filtered.body.tickets.map((ticket: Ticket) => ticket.id)).toEqual([second.id]);
    const ordinary = await request(app).get('/api/tickets?scope=all').set('Authorization', `Bearer ${agentTokens[0]}`).expect(200);
    expect(ordinary.body.tickets.map((ticket: Ticket) => ticket.id).sort()).toEqual([first.id, taken.id].sort());
    await request(app).get(`/api/tickets?projectId=${projects[1]!.id}`).set('Authorization', `Bearer ${agentTokens[0]}`).expect(403);
    expect(store.getAccount(admin.id)).toMatchObject({ role: 'ADMIN', projectId: null });
    await request(app).get('/api/projects').set('Authorization', authorization).expect(200);
  });

  it('accepts, replies as a human, and closes tickets using the administrator identity and existing session', async () => {
    const { app, store, admin, authorization, agents, agentTokens, create } = fixture();
    const ticket = create(1);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(200);
    expect(store.getTicket(ticket.id)?.assigneeId).toBe(admin.id);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', `Bearer ${agentTokens[1]}`).expect(409);
    const reply = await request(app).post(`/api/tickets/${ticket.id}/messages`).set('Authorization', authorization).send({ content: '管理员人工回复' }).expect(201);
    expect(reply.body.message).toMatchObject({ senderId: admin.id, senderType: 'AGENT', senderName: admin.displayName, content: '管理员人工回复' });
    const event = store.db.prepare("SELECT event_type FROM outbox_events WHERE ticket_id = ? ORDER BY rowid DESC LIMIT 1").get(ticket.id);
    expect(event?.event_type).toBe('ticket.message.agent');
    await request(app).post(`/api/tickets/${ticket.id}/close`).set('Authorization', authorization).expect(200);
    const closed = await request(app).get('/api/tickets?scope=closed').set('Authorization', authorization).expect(200);
    expect(closed.body.tickets.map((item: Ticket) => item.id)).toEqual([ticket.id]);
    expect(store.getAccount(agents[1]!.id)?.role).toBe('AGENT');
    expect(store.accountBySession(authorization.slice(7))?.role).toBe('ADMIN');
  });

  it('submits approval decisions with the administrator as the decision maker', async () => {
    const { app, admin, authorization, create } = fixture();
    const ticket = create(0, 'APPROVAL');
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(200);
    await request(app).post(`/api/tickets/${ticket.id}/decision`).set('Authorization', authorization).send({ option: '其他' }).expect(409);
    const decision = await request(app).post(`/api/tickets/${ticket.id}/decision`).set('Authorization', authorization)
      .send({ option: '其他', input: '先完成额外核验' }).expect(200);
    expect(decision.body.ticket).toMatchObject({ status: 'CLOSED_MANUAL', decision: { option: '其他', input: '先完成额外核验', agentId: admin.id } });
    expect(decision.body.message.senderType).toBe('AGENT');
  });

  it('transfers to a ticket project agent and supports release and later acceptance with full history', async () => {
    const { app, store, authorization, projects, agents, agentTokens, create } = fixture();
    const ticket = create(1);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(200);
    const targets = await request(app).get(`/api/agents?projectId=${projects[1]!.id}`).set('Authorization', authorization).expect(200);
    expect(targets.body.agents.map((account: { id: string }) => account.id)).toEqual([agents[1]!.id]);
    await request(app).get('/api/agents').set('Authorization', authorization).expect(400);
    await request(app).get(`/api/agents?projectId=${projects[1]!.id}`).set('Authorization', `Bearer ${agentTokens[0]}`).expect(403);
    await request(app).post(`/api/tickets/${ticket.id}/transfer`).set('Authorization', authorization).send({ agentId: agents[0]!.id }).expect(400);
    await request(app).post(`/api/tickets/${ticket.id}/transfer`).set('Authorization', authorization).send({ agentId: agents[1]!.id }).expect(200);
    expect(store.getTicket(ticket.id)).toMatchObject({ status: 'WAITING', transferred: true, assigneeId: agents[1]!.id });
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(409);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', `Bearer ${agentTokens[1]}`).expect(200);
    await request(app).post(`/api/tickets/${ticket.id}/release`).set('Authorization', `Bearer ${agentTokens[1]}`).expect(200);
    await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(200);
    await request(app).post(`/api/tickets/${ticket.id}/release`).set('Authorization', authorization).expect(200);
    expect(store.listMessages(ticket.id).length).toBeGreaterThanOrEqual(4);
    expect(store.getTicket(ticket.id)).toMatchObject({ status: 'WAITING', transferred: false, assigneeId: null });
  });

  it('does not let administrators overwrite another operator or claim tickets targeted to someone else', async () => {
    const { app, store, authorization, agents, create } = fixture();
    for (const type of ['CHAT', 'APPROVAL'] as const) {
      const ticket = create(0, type); store.acceptTicket(ticket.id, agents[0]!.id, `group-${type}`);
      for (const [action, body] of [['messages', { content: '不能代回复' }], ['close', {}], ['release', {}], ['transfer', { agentId: agents[0]!.id }], ['decision', { option: '允许' }]] as const) {
        const response = await request(app).post(`/api/tickets/${ticket.id}/${action}`).set('Authorization', authorization).send(body);
        expect([403, 409]).toContain(response.status);
      }
      await request(app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', authorization).expect(409);
      expect(store.getTicket(ticket.id)).toMatchObject({ status: 'PROCESSING', assigneeId: agents[0]!.id, decision: null });
    }
  });

  it('delivers project events to administrator workbenches without granting other project agents access', async () => {
    const { app, httpServer, adminToken, authorization, projects, robots, agentTokens } = fixture();
    await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address(); if (!address || typeof address === 'string') throw new Error('Missing server address');
    const socketUrl = `http://127.0.0.1:${address.port}`;
    const sockets: Socket[] = [];
    cleanups.push(async () => { for (const socket of sockets) socket.disconnect(); });
    function next<T>(socket: Socket, event: string) { return new Promise<T>((resolve, reject) => {
      const receive = (value: T) => { clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => { socket.off(event, receive); reject(new Error(`Timed out: ${event}`)); }, 2500); socket.once(event, receive);
    }); }
    async function socketFor(token: string) {
      const socket = connect(socketUrl, { auth: { token }, transports: ['websocket'], autoConnect: false, reconnection: false });
      sockets.push(socket); const ready = next(socket, 'connect'); socket.connect(); await ready; return socket;
    }
    const adminSocket = await socketFor(adminToken); const outsider = await socketFor(agentTokens[0]!);
    const outsideEvents: unknown[] = []; outsider.on('ticket.created', event => outsideEvents.push(event));
    const incoming = next<Ticket>(adminSocket, 'ticket.created');
    const created = await request(app).post(`/api/ai/projects/${projects[1]!.id}/tickets`).set('x-api-key', robots[1]!.apiKey!)
      .send({ title: '实时到达', content: '管理员可及时处理' }).expect(201);
    expect((await incoming).id).toBe(created.body.ticket.id);
    const accepted = next<Ticket>(adminSocket, 'ticket.accepted');
    await request(app).post(`/api/tickets/${created.body.ticket.id}/accept`).set('Authorization', authorization).expect(200);
    expect((await accepted).id).toBe(created.body.ticket.id);
    const replied = next<{ message: { senderType: string } }>(adminSocket, 'message.created');
    await request(app).post(`/api/tickets/${created.body.ticket.id}/messages`).set('Authorization', authorization).send({ content: '已收到' }).expect(201);
    expect((await replied).message.senderType).toBe('AGENT');
    const released = next<Ticket>(adminSocket, 'ticket.updated');
    await request(app).post(`/api/tickets/${created.body.ticket.id}/release`).set('Authorization', authorization).expect(200);
    expect((await released).status).toBe('WAITING');
    expect(outsideEvents).toEqual([]);
  });
});
