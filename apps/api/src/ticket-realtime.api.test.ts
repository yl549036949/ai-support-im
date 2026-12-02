import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as connect, type Socket } from 'socket.io-client';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { createApplication } from './server.js';
import type { Ticket } from './types.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())); });

function nextEvent<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const onEvent = (value: T) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { socket.off(event, onEvent); reject(new Error(`Timed out waiting for ${event}`)); }, 3000);
    socket.once(event, onEvent);
  });
}

async function fixture() {
  const store = new Store(':memory:'); seedTestData(store);
  const application = createApplication({ store });
  const sockets: Socket[] = [];
  cleanups.push(async () => {
    sockets.forEach(socket => socket.disconnect());
    await new Promise<void>(resolve => application.io.close(() => resolve()));
  });
  await new Promise<void>(resolve => application.httpServer.listen(0, '127.0.0.1', resolve));
  const address = application.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing server port');
  const url = `http://127.0.0.1:${address.port}`;
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agents = accounts.filter(account => account.role === 'AGENT');
  const logins = await Promise.all(agents.map(agent => request(application.app).post('/api/auth/login')
    .send({ username: agent.username, password: '123456' }).expect(200)));
  async function socketForToken(token: string) {
    const socket = connect(url, {
      auth: { token }, transports: ['websocket'], forceNew: true, autoConnect: false,
    });
    sockets.push(socket);
    const connected = nextEvent(socket, 'connect'); socket.connect(); await connected;
    return socket;
  }
  const socketFor = (index: number) => socketForToken(String(logins[index]!.body.token));
  return { ...application, project, robot, agents, socketFor, socketForToken, authorization: logins.map(login => `Bearer ${login.body.token}`) };
}

describe('routed ticket realtime visibility', () => {
  it.each(['transfer', 'release'] as const)('broadcasts %s to the project and places the old ticket on the first page in all/waiting', async action => {
    const { app, store, project, robot, agents, authorization, socketFor } = await fixture();
    const old = store.createTicket({ projectId: project.id, robotId: robot.id, targetAccountId: agents[0]!.id, title: '旧工单流转', content: '保留历史' }).ticket;
    store.acceptTicket(old.id, agents[0]!.id);
    store.db.prepare('UPDATE tickets SET created_at = ?, last_message_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', old.id);
    for (let index = 0; index < 15; index++) {
      const newer = store.createTicket({ projectId: project.id, robotId: robot.id, title: `较新待处理${index}`, content: '测试分页' }).ticket;
      store.db.prepare('UPDATE tickets SET last_message_at = ? WHERE id = ?').run(new Date(Date.now() - 60000).toISOString(), newer.id);
    }
    const [source, target] = await Promise.all([socketFor(0), socketFor(1)]);
    const events = Promise.all([nextEvent<Ticket>(source, 'ticket.updated'), nextEvent<Ticket>(target, 'ticket.updated')]);
    const routed = await request(app).post(`/api/tickets/${old.id}/${action}`).set('Authorization', authorization[0]!)
      .send(action === 'transfer' ? { agentId: agents[1]!.id } : {}).expect(200);
    for (const event of await events) expect(event).toMatchObject({ id: old.id, status: 'WAITING', assigneeId: action === 'transfer' ? agents[1]!.id : null,
      targetAccountId: action === 'transfer' ? agents[1]!.id : null, transferred: action === 'transfer' });
    expect(routed.body.ticket.lastMessageAt).toBe(routed.body.message.createdAt);
    for (const scope of ['all', 'waiting']) {
      const page = await request(app).get('/api/tickets').query({ scope, page: 1, pageSize: 10 })
        .set('Authorization', authorization[1]!).expect(200);
      expect(page.body.pagination.total).toBe(16);
      expect(page.body.tickets[0]).toMatchObject({ id: old.id, transferred: action === 'transfer' });
      expect(page.body.tickets[0].lastMessage).toBe(routed.body.message.content);
    }
    const history = await request(app).get(`/api/tickets/${old.id}`).set('Authorization', authorization[1]!).expect(200);
    expect(history.body.messages.map((message: { content: string }) => message.content)).toContain('保留历史');
    const sourcePage = await request(app).get('/api/tickets?scope=waiting&pageSize=50').set('Authorization', authorization[0]!).expect(200);
    expect(sourcePage.body.tickets.some((ticket: Ticket) => ticket.id === old.id)).toBe(action === 'release');
  });

  it('restores current transfer and release data after a disconnected agent reconnects', async () => {
    const { app, store, project, robot, agents, authorization, socketFor } = await fixture();
    const socket = await socketFor(1);
    socket.disconnect();
    const ids: string[] = [];
    for (const action of ['transfer', 'release']) {
      const ticket = store.createTicket({ projectId: project.id, robotId: robot.id, title: action, content: '断线期间流转' }).ticket;
      store.acceptTicket(ticket.id, agents[0]!.id);
      await request(app).post(`/api/tickets/${ticket.id}/${action}`).set('Authorization', authorization[0]!)
        .send(action === 'transfer' ? { agentId: agents[1]!.id } : {}).expect(200);
      ids.push(ticket.id);
    }
    const connected = nextEvent(socket, 'connect'); socket.connect(); await connected;
    for (const scope of ['all', 'waiting']) {
      const page = await request(app).get(`/api/tickets?scope=${scope}`).set('Authorization', authorization[1]!).expect(200);
      expect(page.body.tickets.map((ticket: Ticket) => ticket.id).sort()).toEqual([...ids].sort());
    }
    const acceptedEvent = nextEvent<Ticket>(socket, 'ticket.accepted');
    await request(app).post(`/api/tickets/${ids[1]}/accept`).set('Authorization', authorization[0]!).expect(200);
    expect((await acceptedEvent).id).toBe(ids[1]);
  });
});

describe('account profile realtime updates', () => {
  it('broadcasts saved avatars to admin and project sessions, updates existing history, and supports removal', async () => {
    const { app, store, project, robot, agents, authorization, socketFor, socketForToken } = await fixture();
    const admin = store.createSession(store.getAccountByUsername('admin')!.id);
    const otherProject = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 20 });
    const outsider = store.createAccount({ projectId: otherProject.id, username: 'profile-outsider', displayName: '其他项目', role: 'AGENT', password: '123456' }).account;
    const sockets = await Promise.all([socketForToken(admin.token), socketFor(0), socketFor(1)]);
    const outsiderSocket = await socketForToken(store.createSession(outsider.id).token);
    const outsideEvents: unknown[] = [];
    outsiderSocket.on('account.profile.updated', event => outsideEvents.push(event));
    const ticket = store.createTicket({ projectId: project.id, robotId: robot.id, title: '已有头像消息', content: 'AI 原始消息' }).ticket;
    store.acceptTicket(ticket.id, agents[0]!.id);
    store.addMessage({ ticketId: ticket.id, senderId: agents[0]!.id, senderType: 'AGENT', senderName: agents[0]!.displayName, content: '成员历史回复' });
    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cL1sAAAAASUVORK5CYII=';
    for (const { account, path, token } of [
      { account: agents[0]!, path: `/api/projects/${project.id}/accounts/${agents[0]!.id}`, token: `Bearer ${admin.token}` },
      { account: agents[0]!, path: '/api/account/settings', token: authorization[0]! },
      { account: robot, path: `/api/projects/${project.id}/accounts/${robot.id}`, token: `Bearer ${admin.token}` },
    ]) {
      for (const avatarUrl of [avatar, null]) {
        const events = Promise.all(sockets.map(socket => nextEvent<Record<string, unknown>>(socket, 'account.profile.updated')));
        const updated = await request(app).patch(path).set('Authorization', token).send({ avatarUrl }).expect(200);
        expect(updated.body.account.avatarUrl).toBe(avatarUrl);
        for (const event of await events) {
          expect(event).toEqual({ id: account.id, projectId: project.id, displayName: account.displayName, description: account.description, avatarUrl, avatarColor: account.avatarColor });
        }
        const list = await request(app).get(`/api/projects/${project.id}/accounts`).set('Authorization', `Bearer ${admin.token}`).expect(200);
        expect(list.body.accounts.find((item: { id: string }) => item.id === account.id).avatarUrl).toBe(avatarUrl);
        const history = await request(app).get(`/api/tickets/${ticket.id}`).set('Authorization', authorization[0]!).expect(200);
        expect(history.body.messages.find((message: { senderId: string }) => message.senderId === account.id).senderAvatarUrl).toBe(avatarUrl);
        if (account.role === 'ROBOT') {
          const tickets = await request(app).get('/api/tickets?scope=processing').set('Authorization', authorization[0]!).expect(200);
          expect(tickets.body.tickets[0].robotAvatarUrl).toBe(avatarUrl);
        }
      }
    }
    expect(outsideEvents).toEqual([]);
  });
});
