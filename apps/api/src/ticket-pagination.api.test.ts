import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';

async function fixture() {
  const store = new Store(':memory:'); seedTestData(store);
  const { app } = createApplication({ store, im: new MockImGateway() });
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agents = accounts.filter(account => account.role === 'AGENT');
  const login = await request(app).post('/api/auth/login').send({ username: agents[0]!.username, password: '123456' }).expect(200);
  const authorization = `Bearer ${String(login.body.token)}`;
  const tickets = Array.from({ length: 23 }, (_, index) => {
    const ticket = store.createTicket({ projectId: project.id, robotId: robot.id, title: `工单${String(index + 1).padStart(2, '0')}`, content: `分页测试消息${index + 1}` }).ticket;
    const time = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
    store.db.prepare('UPDATE tickets SET created_at = ?, last_message_at = ? WHERE id = ?').run(time, time, ticket.id);
    return ticket;
  });
  return { app, store, project, robot, agents, tickets, authorization };
}

describe('agent ticket pagination', () => {
  it('paginates visible tickets before returning rows, excluding other projects and transfers to other agents from totals', async () => {
    const { app, store, project, robot, agents, authorization } = await fixture();
    const hidden = store.createTicket({ projectId: project.id, robotId: robot.id, title: '其他客服专属', content: '不可见' }).ticket;
    store.acceptTicket(hidden.id, agents[0]!.id, 'hidden-group'); store.routeTicket(hidden.id, agents[0]!, agents[1]!);
    const mine = store.createTicket({ projectId: project.id, robotId: robot.id, title: '转给我的', content: '可见' }).ticket;
    store.acceptTicket(mine.id, agents[1]!.id, 'my-group'); store.routeTicket(mine.id, agents[1]!, agents[0]!);
    const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 20 });
    const otherRobot = store.createAccount({ projectId: other.id, role: 'ROBOT', username: 'isolated-robot', displayName: '隔离 AI' }).account;
    store.createTicket({ projectId: other.id, robotId: otherRobot.id, title: '跨项目', content: '不可见' });
    const ids: string[] = [];
    for (const page of [1, 2, 3]) {
      const response = await request(app).get(`/api/tickets?scope=waiting&page=${page}&pageSize=10`).set('Authorization', authorization).expect(200);
      expect(response.body.pagination).toEqual({ page, pageSize: 10, total: 24, totalPages: 3 });
      expect(response.body.tickets).toHaveLength(page === 3 ? 4 : 10);
      ids.push(...response.body.tickets.map((ticket: { id: string }) => ticket.id));
    }
    expect(new Set(ids).size).toBe(24); expect(ids).toContain(mine.id); expect(ids).not.toContain(hidden.id);
  });

  it('searches across all pages, supports short IDs with # and treats wildcard characters literally', async () => {
    const { app, tickets, authorization } = await fixture();
    const first = await request(app).get('/api/tickets?scope=waiting').set('Authorization', authorization).expect(200);
    expect(first.body.tickets.some((ticket: { id: string }) => ticket.id === tickets[0]!.id)).toBe(false);
    const match = await request(app).get('/api/tickets').query({ scope: 'waiting', keyword: '工单01' }).set('Authorization', authorization).expect(200);
    expect(match.body.pagination.total).toBe(1); expect(match.body.tickets[0].id).toBe(tickets[0]!.id);
    const byId = await request(app).get('/api/tickets').query({ scope: 'waiting', keyword: `#${tickets[0]!.id.slice(0, 8)}` }).set('Authorization', authorization).expect(200);
    expect(byId.body.tickets[0].id).toBe(tickets[0]!.id);
    const byMessage = await request(app).get('/api/tickets').query({ scope: 'all', keyword: '分页测试消息23' }).set('Authorization', authorization).expect(200);
    expect(byMessage.body.pagination.total).toBe(1); expect(byMessage.body.tickets[0].id).toBe(tickets[22]!.id);
    const none = await request(app).get('/api/tickets').query({ keyword: '%' }).set('Authorization', authorization).expect(200);
    expect(none.body.pagination.total).toBe(0);
  });

  it('clamps a vanished last page after tickets close and returns a usable empty first page', async () => {
    const { app, store, robot, tickets, authorization } = await fixture();
    const before = await request(app).get('/api/tickets?page=3&pageSize=10').set('Authorization', authorization).expect(200);
    expect(before.body.tickets).toHaveLength(3);
    for (const ticket of tickets.slice(0, 3)) store.closeTicketByRobotWithMessage({ ticketId: ticket.id, robotId: robot.id, senderName: robot.displayName, content: '测试结束' });
    const after = await request(app).get('/api/tickets?page=3&pageSize=10').set('Authorization', authorization).expect(200);
    expect(after.body.pagination).toEqual({ page: 2, pageSize: 10, total: 20, totalPages: 2 });
    expect(after.body.tickets).toHaveLength(10);
    const none = await request(app).get('/api/tickets').query({ page: 5, keyword: '没有这样的工单' }).set('Authorization', authorization).expect(200);
    expect(none.body.pagination).toEqual({ page: 1, pageSize: 10, total: 0, totalPages: 1 }); expect(none.body.tickets).toEqual([]);
  });

  it('combines scope and closed-status filters with the same visibility rules for counts and pages', async () => {
    const { app, store, agents, tickets, authorization } = await fixture();
    store.acceptTicket(tickets[0]!.id, agents[0]!.id, 'processing');
    store.acceptTicket(tickets[1]!.id, agents[0]!.id, 'manual'); store.closeTicket(tickets[1]!.id, 'CLOSED_MANUAL', '测试关闭', agents[0]!.id);
    store.acceptTicket(tickets[2]!.id, agents[0]!.id, 'timeout');
    store.db.prepare('UPDATE tickets SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', tickets[2]!.id); store.closeExpiredTickets();
    store.acceptTicket(tickets[3]!.id, agents[1]!.id, 'not-mine');
    const all = await request(app).get('/api/tickets?scope=all&pageSize=50').set('Authorization', authorization).expect(200);
    expect(all.body.pagination.total).toBe(22);
    expect(all.body.tickets.some((ticket: { id: string }) => ticket.id === tickets[3]!.id)).toBe(false);
    const processing = await request(app).get('/api/tickets?scope=processing').set('Authorization', authorization).expect(200);
    expect(processing.body.pagination.total).toBe(1); expect(processing.body.tickets[0].id).toBe(tickets[0]!.id);
    const closed = await request(app).get('/api/tickets?scope=closed&status=CLOSED_TIMEOUT').set('Authorization', authorization).expect(200);
    expect(closed.body.pagination.total).toBe(1); expect(closed.body.tickets[0].id).toBe(tickets[2]!.id);
  });

  it('rejects invalid paging and filter parameters and still requires an agent session', async () => {
    const { app, authorization } = await fixture();
    await request(app).get('/api/tickets').expect(401);
    for (const query of [{ page: 0 }, { page: -1 }, { page: 1.5 }, { page: 'bad' }, { pageSize: 0 }, { pageSize: 51 }, { scope: 'invalid' }, { status: 'WAITING' }, { scope: 'waiting', status: 'CLOSED_MANUAL' }]) {
      await request(app).get('/api/tickets').query(query).set('Authorization', authorization).expect(400);
    }
  });
});
