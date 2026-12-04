import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { WebhookDispatcher } from './webhooks.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'ai-history-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'history-admin', password: 'history-password' });
  const project = store.createProject({ name: '历史查询项目', idleTimeoutMinutes: 999, waitingTimeoutMinutes: 999 });
  const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 999 });
  const ai = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'history-ai', displayName: '历史查询 AI' });
  const peer = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'history-peer', displayName: '协作 AI' });
  const observer = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'history-observer', displayName: '无关 AI' });
  const outsider = store.createAccount({ projectId: other.id, role: 'ROBOT', username: 'history-outsider', displayName: '其他项目 AI' });
  const member = store.createAccount({ projectId: project.id, role: 'AGENT', username: 'history-member', displayName: '企业成员', password: 'member-password' }).account;
  const auth = `Bearer ${store.createSession(member.id).token}`;
  const application = createApplication({ store, uploadDirectory: directory, webhookDispatcher: new WebhookDispatcher(store, async () => new Response('ok')) });
  cleanups.push(() => { store.db.close(); });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const create = (extra: Partial<Parameters<Store['createTicket']>[0]> = {}) => store.createTicket({
    projectId: project.id, robotId: ai.account.id, targetAccountId: peer.account.id, title: '历史库存查询', content: '请核对库存', ...extra,
  });
  const close = (id: string, key = ai.apiKey!) => request(application.app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', key).send({ message: '库存问题已解决' });
  const list = (query: Record<string, string | number> = {}, key = ai.apiKey!) => request(application.app).get('/api/ai/tickets').set('x-api-key', key).query({ status: 'CLOSED', ...query });
  const detail = (id: string, key = ai.apiKey!) => request(application.app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', key);
  return { ...application, project, other, ai, peer, observer, outsider, member, auth, create, close, list, detail };
}

const ids = (tickets: Array<{ id: string }>) => tickets.map(ticket => ticket.id).sort();

describe('AI history list to full ticket contents', () => {
  it('lists manual/approval/timeout history from both directions and excludes open or unrelated tickets', async () => {
    const f = fixture();
    const outgoing = f.create().ticket;
    await f.close(outgoing.id).expect(200);
    const approval = f.create({ robotId: f.peer.account.id, targetAccountId: f.ai.account.id, type: 'APPROVAL', options: ['允许', '拒绝'] }).ticket;
    await request(f.app).post(`/api/ai/tickets/${approval.id}/decision`).set('x-api-key', f.ai.apiKey!).send({ option: '允许' }).expect(200);
    const human = await request(f.app).post('/api/tickets').set('Authorization', f.auth)
      .send({ targetAccountId: f.ai.account.id, title: '人工发起的历史工单', content: '请查询库存' }).expect(201);
    await f.close(human.body.ticket.id).expect(200);
    const timeout = f.create({ targetAccountId: undefined }).ticket;
    f.store.db.prepare('UPDATE tickets SET waiting_expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', timeout.id);
    expect(f.store.closeExpiredTickets().some(ticket => ticket.id === timeout.id)).toBe(true);
    f.create();
    f.create({ targetAccountId: f.member.id });
    const unrelated = f.create({ robotId: f.peer.account.id, targetAccountId: f.member.id }).ticket;
    await f.close(unrelated.id, f.peer.apiKey!).expect(200);
    const outside = f.create({ projectId: f.other.id, robotId: f.outsider.account.id, targetAccountId: undefined }).ticket;
    await f.close(outside.id, f.outsider.apiKey!).expect(200);

    const all = await f.list().expect(200);
    expect(ids(all.body.tickets)).toEqual(ids([outgoing, approval, human.body.ticket, timeout]));
    expect(all.body.pagination.total).toBe(4);
    expect(ids((await f.list({ direction: 'outgoing' }).expect(200)).body.tickets)).toEqual(ids([outgoing, timeout]));
    expect(ids((await f.list({ direction: 'incoming' }).expect(200)).body.tickets)).toEqual(ids([approval, human.body.ticket]));
    expect((await f.list({ status: 'CLOSED_MANUAL' }).expect(200)).body.pagination.total).toBe(3);
    expect(ids((await f.list({ status: 'CLOSED_TIMEOUT' }).expect(200)).body.tickets)).toEqual([timeout.id]);
    for (const ticket of all.body.tickets) {
      const contents = await f.detail(ticket.id).expect(200);
      expect(contents.body.ticket.id).toBe(ticket.id);
      expect(contents.body.messages.length).toBeGreaterThan(0);
    }
    expect((await f.detail(approval.id).expect(200)).body.ticket.decision.option).toBe('允许');
    expect((await f.detail(timeout.id).expect(200)).body.ticket.decision).toBeNull();
  });

  it('paginates and searches history without changing messages, timers or outbox events', async () => {
    const f = fixture(), tickets = [];
    for (let index = 0; index < 4; index++) {
      const ticket = f.create({ title: `历史库存 ${index}` }).ticket;
      await f.close(ticket.id).expect(200);
      f.store.db.prepare('UPDATE tickets SET last_message_at = ? WHERE id = ?').run(`2026-12-0${index + 1}T00:00:00.000Z`, ticket.id);
      tickets.push(ticket);
    }
    const snapshot = () => ['tickets', 'messages', 'outbox_events'].map(table => f.store.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = snapshot();
    const first = await f.list({ page: 1, pageSize: 2 }).expect(200);
    expect(first.body.tickets.map((ticket: { id: string }) => ticket.id)).toEqual([tickets[3]!.id, tickets[2]!.id]);
    expect(first.body.pagination).toEqual({ page: 1, pageSize: 2, total: 4, totalPages: 2 });
    const last = await f.list({ page: 99, pageSize: 2 }).expect(200);
    expect(last.body.tickets.map((ticket: { id: string }) => ticket.id)).toEqual([tickets[1]!.id, tickets[0]!.id]);
    expect(last.body.pagination.page).toBe(2);
    expect(ids((await f.list({ keyword: '库存 1' }).expect(200)).body.tickets)).toEqual([tickets[1]!.id]);
    expect(ids((await f.list({ keyword: '#' + tickets[2]!.id.slice(0, 8) }).expect(200)).body.tickets)).toEqual([tickets[2]!.id]);
    expect((await f.list({ keyword: "' OR 1=1 --" }).expect(200)).body.tickets).toEqual([]);
    for (const ticket of tickets) await f.detail(ticket.id).expect(200);
    expect(snapshot()).toEqual(before);
  });

  it('returns the original contents, metadata, files and identities when opening a historical list entry', async () => {
    const f = fixture(), text = '# 历史工单材料\n商品 SKU-001 库存记录。';
    const uploaded = await request(f.app).post(`/api/ai/projects/${f.project.id}/files`).set('x-api-key', f.ai.apiKey!).attach('file', Buffer.from(text), '历史材料.md').expect(201);
    const created = f.create({ title: '带材料的历史查询', content: '请查询 SKU-001 库存，材料在附件中。', metadata: { sku: 'SKU-001', extra: { warehouse: 'WH-01' } }, attachmentIds: [uploaded.body.file.id] });
    await request(f.app).post(`/api/ai/tickets/${created.ticket.id}/messages`).set('x-api-key', f.peer.apiKey!)
      .send({ content: '核验后库存为 42 件。', metadata: { available: 42 } }).expect(201);
    await f.close(created.ticket.id).expect(200);
    const list = await f.list({ keyword: '带材料的历史查询' }).expect(200);
    const history = await f.detail(list.body.tickets[0].id).expect(200);
    expect(history.body.ticket).toMatchObject({ id: created.ticket.id, type: 'CHAT', status: 'CLOSED_MANUAL', initiator: { id: f.ai.account.id }, target: { id: f.peer.account.id } });
    expect(history.body.messages.map((message: { content: string }) => message.content)).toEqual([created.message.content, '核验后库存为 42 件。', '库存问题已解决']);
    expect(history.body.messages[0]).toMatchObject({ metadata: created.message.metadata, sender: { id: f.ai.account.id }, attachments: [{ id: uploaded.body.file.id, name: '历史材料.md' }] });
    expect(history.body.messages[1].metadata).toEqual({ available: 42 });
    const file = await request(f.app).get(uploaded.body.file.downloadPath).set('x-api-key', f.ai.apiKey!).expect(200);
    expect(file.text).toBe(text);
  });

  it('enforces AI identity, project and ai.read boundaries for history lists and contents', async () => {
    const f = fixture(), ticket = f.create().ticket;
    await f.close(ticket.id).expect(200);
    await request(f.app).get('/api/ai/tickets?status=CLOSED').expect(401);
    await request(f.app).get(`/api/ai/tickets/${ticket.id}/messages`).set('x-api-key', 'invalid-key').expect(401);
    for (const account of [f.observer, f.outsider]) {
      expect((await f.list({ projectId: f.project.id, robotId: f.ai.account.id }, account.apiKey!).expect(200)).body.tickets).toEqual([]);
      await f.detail(ticket.id, account.apiKey!).expect(403);
    }
    const role = f.store.roles.create({ name: '禁止读取', roleType: 'AI', permissions: [] });
    f.store.updateAccount(f.ai.account.id, f.project.id, { roleId: role.id });
    await f.list().expect(403);
    await f.detail(ticket.id).expect(403);
    f.store.roles.update(role.id, { permissions: ['ai.read'] });
    expect((await f.list().expect(200)).body.pagination.total).toBe(1);
    await f.detail(ticket.id).expect(200);
    await f.detail('00000000-0000-4000-8000-000000000000').expect(404);
  });

  it('returns an empty history page and rejects invalid filters or pagination', async () => {
    const f = fixture();
    f.create();
    const empty = await f.list({ page: 99 }).expect(200);
    expect(empty.body).toEqual({ tickets: [], pagination: { page: 1, pageSize: 10, total: 0, totalPages: 1 } });
    const invalidQueries: Array<Record<string, string | number>> = [{ status: 'closed' }, { direction: 'other' }, { page: 0 }, { pageSize: 51 }];
    for (const query of invalidQueries) {
      expect((await f.list(query).expect(400)).body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('preserves transfer context in the initiator and current receiving AI histories', async () => {
    const f = fixture(), ticket = f.create({ targetAccountId: f.member.id }).ticket;
    await request(f.app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', f.auth).expect(200);
    await request(f.app).post(`/api/tickets/${ticket.id}/messages`).set('Authorization', f.auth).send({ content: '转交 AI 前的人工说明' }).expect(201);
    await request(f.app).post(`/api/tickets/${ticket.id}/transfer`).set('Authorization', f.auth).send({ targetAccountId: f.peer.account.id }).expect(200);
    await f.close(ticket.id, f.peer.apiKey!).expect(200);
    for (const [account, direction] of [[f.ai, 'outgoing'], [f.peer, 'incoming']] as const) {
      expect(ids((await f.list({ direction }, account.apiKey!).expect(200)).body.tickets)).toEqual([ticket.id]);
      const history = await f.detail(ticket.id, account.apiKey!).expect(200);
      expect(history.body.messages.map((message: { content: string }) => message.content)).toContain('转交 AI 前的人工说明');
      expect(history.body.messages.some((message: { senderType: string }) => message.senderType === 'SYSTEM')).toBe(true);
    }
  });
});
