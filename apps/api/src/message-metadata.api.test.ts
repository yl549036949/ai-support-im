import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io as connect } from 'socket.io-client';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { encryptSigningSecret, WebhookDispatcher } from './webhooks.js';
import { MAX_METADATA_BYTES } from './metadata.js';
import type { Message } from './types.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'message-metadata-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'metadata-admin', password: 'metadata-password' });
  const project = store.createProject({ name: '自定义字段项目', idleTimeoutMinutes: 999 });
  const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 999 });
  const ai = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'sender-ai', displayName: '发送 AI' });
  const peer = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'receiver-ai', displayName: '接收 AI' });
  const outsider = store.createAccount({ projectId: other.id, role: 'ROBOT', username: 'outside-ai', displayName: '外部 AI' });
  const member = store.createAccount({ projectId: project.id, role: 'AGENT', username: 'metadata-member', displayName: '企业成员', password: 'member-password' }).account;
  const auth = `Bearer ${store.createSession(member.id).token}`;
  const fetchMock = vi.fn(async (_url: Parameters<typeof fetch>[0], _options?: Parameters<typeof fetch>[1]) => new Response('ok'));
  const application = createApplication({ store, uploadDirectory: directory, webhookDispatcher: new WebhookDispatcher(store, fetchMock) });
  cleanups.push(() => { store.db.close(); });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const create = (extra: object = {}, key?: string) => {
    const req = request(application.app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!);
    if (key) req.set('Idempotency-Key', key);
    return req.send({ title: '查询库存', content: '请查询商品库存', targetAccountId: peer.account.id, ...extra });
  };
  const append = (id: string, extra: object = {}, key?: string) => {
    const req = request(application.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', peer.apiKey!);
    if (key) req.set('Idempotency-Key', key);
    return req.send({ content: '库存已查询', ...extra });
  };
  return { ...application, project, ai, peer, outsider, member, auth, create, append, fetchMock };
}

describe('message custom metadata', () => {
  it('preserves arbitrary keys and JSON values across AI creation, replies, queries and signed webhooks', async () => {
    const f = fixture();
    f.store.createWebhook({ projectId: f.project.id, name: '业务通知', url: 'https://example.test/metadata', robotId: f.peer.account.id,
      eventTypes: ['ticket.created', 'ticket.message.robot'], timeoutSeconds: 5, maxRetries: 0, signingSecretEncrypted: encryptSigningSecret('metadata-secret') });
    const metadata = JSON.parse('{"action":"query_inventory","商品":"SKU-001","data":{"items":[1,true,null,{"":"值","__proto__":{"flag":true}}]},"constructor":"自定义","__proto__":{"notPlatformPermissions":true}}');
    const created = await f.create({ metadata }).expect(201);
    expect(created.body.message.metadata).toEqual(metadata);
    expect(created.body.ticket).toMatchObject({ status: 'PROCESSING', decision: null, targetAccountId: f.peer.account.id });
    const answer = { action: 'inventory_result', available: 42, complete: true };
    const reply = await f.append(created.body.ticket.id, { metadata: answer }).expect(201);
    expect(reply.body.message.metadata).toEqual(answer);
    const history = await request(f.app).get(`/api/ai/tickets/${created.body.ticket.id}/messages`).set('x-api-key', f.ai.apiKey!).expect(200);
    expect(history.body.messages.map((message: Message) => message.metadata)).toEqual([metadata, answer]);
    expect(f.store.listMessages(created.body.ticket.id).map(message => message.metadata)).toEqual([metadata, answer]);
    await f.webhookDispatcher.dispatchDue();
    const events = f.fetchMock.mock.calls.map(call => JSON.parse(String(call[1]?.body)));
    expect(events.map(event => event.data.message.metadata)).toEqual([metadata, answer]);
    expect(events.every(event => event.data.message.sender.id === event.data.message.senderId)).toBe(true);
    expect(f.fetchMock.mock.calls.every(call => Boolean((call[1]?.headers as Record<string, string>)['X-Webhook-Signature']))).toBe(true);
  });

  it('accepts any number of fields within 16 KiB and measures UTF-8 serialized JSON bytes', async () => {
    const f = fixture();
    const many = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`field_${index}`, index]));
    expect((await f.create({ metadata: many }).expect(201)).body.message.metadata).toEqual(many);
    const overhead = Buffer.byteLength(JSON.stringify({ value: '' }));
    const exact = { value: 'a'.repeat(MAX_METADATA_BYTES - overhead) };
    const created = await f.create({ metadata: exact }).expect(201);
    expect(created.body.message.metadata).toEqual(exact);
    await f.append(created.body.ticket.id, { metadata: { value: exact.value + 'a' } }).expect(400);
    const multibyte = { value: '中'.repeat(6000) };
    expect(JSON.stringify(multibyte).length).toBeLessThan(MAX_METADATA_BYTES);
    const invalid = await f.create({ metadata: multibyte }).expect(400);
    expect(invalid.body).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('16384') });
  });

  it('rejects non-object metadata and keeps empty/null/omitted metadata compatible with existing message rules', async () => {
    const f = fixture();
    for (const metadata of ['text', 1, true, [], ['field']]) await f.create({ metadata }).expect(400);
    for (const metadata of [undefined, null, {}]) {
      const created = await f.create({ metadata }).expect(201);
      expect(created.body.message.metadata).toEqual(metadata ?? null);
      const reply = await f.append(created.body.ticket.id, { metadata }).expect(201);
      expect(reply.body.message.metadata).toEqual(metadata ?? null);
    }
    const created = await f.create().expect(201);
    await f.append(created.body.ticket.id, { content: '', metadata: { action: 'query' } }).expect(400);
  });

  it('includes metadata in create/reply idempotency and does not resend a changed business request under the same key', async () => {
    const f = fixture(), metadata = { sku: 'SKU-001' };
    const created = await f.create({ metadata }, 'create-query').expect(201);
    const repeated = await f.create({ metadata }, 'create-query').expect(201);
    expect(repeated.body.message).toEqual(created.body.message);
    await f.create({ metadata: { sku: 'SKU-002' } }, 'create-query').expect(409);
    const id = created.body.ticket.id;
    const reply = await f.append(id, { metadata }, 'reply-query').expect(201);
    expect((await f.append(id, { metadata }, 'reply-query').expect(201)).body.message.id).toBe(reply.body.message.id);
    await f.append(id, { metadata: { sku: 'SKU-002' } }, 'reply-query').expect(409);
    expect(f.store.listMessages(id)).toHaveLength(2);
    expect(f.store.db.prepare('SELECT COUNT(*) count FROM outbox_events WHERE ticket_id = ?').get(id)?.count).toBe(3);
  });

  it('carries metadata in human-initiated messages, human replies and realtime notifications', async () => {
    const f = fixture(), metadata = { task: 'inventory', filters: { onlyAvailable: true } };
    const created = await request(f.app).post('/api/tickets').set('Authorization', f.auth)
      .send({ targetAccountId: f.peer.account.id, title: '人工查询', content: '请查询库存', metadata }).expect(201);
    expect(created.body.message.metadata).toEqual(metadata);
    await new Promise<void>(resolve => f.httpServer.listen(0, '127.0.0.1', resolve));
    const address = f.httpServer.address(); if (!address || typeof address === 'string') throw new Error('Missing test port');
    const socket = connect(`http://127.0.0.1:${address.port}`, { auth: { token: f.auth.slice(7) }, transports: ['websocket'], autoConnect: false });
    cleanups.push(() => { socket.disconnect(); });
    await new Promise<void>(resolve => { socket.once('connect', resolve); socket.connect(); });
    const live = new Promise<Message>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing metadata live event')), 2000);
      socket.once('message.created', event => { clearTimeout(timer); resolve(event.message); });
    });
    const reply = await f.append(created.body.ticket.id, { metadata: { available: 8 } }).expect(201);
    expect((await live).metadata).toEqual(reply.body.message.metadata);
    await request(f.app).post(`/api/tickets/${created.body.ticket.id}/messages`).set('Authorization', f.auth)
      .send({ content: '请再查询另一仓库', metadata: { warehouseId: 'WH-02' } }).expect(201);
    const history = await request(f.app).get(`/api/tickets/${created.body.ticket.id}`).set('Authorization', f.auth).expect(200);
    expect(history.body.messages.at(-1).metadata).toEqual({ warehouseId: 'WH-02' });
  });

  it('keeps metadata inside message data and enforces project, participant and role permissions', async () => {
    const f = fixture();
    const created = await f.create({ metadata: { senderId: f.outsider.account.id, targetAccountId: f.outsider.account.id, status: 'CLOSED_MANUAL', permissions: ['*'] } }).expect(201);
    const id = created.body.ticket.id;
    expect(created.body.message.senderId).toBe(f.ai.account.id);
    expect(created.body.ticket).toMatchObject({ targetAccountId: f.peer.account.id, status: 'PROCESSING' });
    await request(f.app).get(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.outsider.apiKey!).expect(403);
    await request(f.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.outsider.apiKey!).send({ content: '越权', metadata: {} }).expect(403);
    const role = f.store.roles.create({ name: '只读 AI', roleType: 'AI', permissions: ['ai.read'] });
    f.store.updateAccount(f.peer.account.id, f.project.id, { roleId: role.id });
    await f.append(id, { metadata: { permissions: ['ai.reply'] } }).expect(403);
    expect(f.store.listMessages(id)).toHaveLength(1);
  });

  it.each(['AI', 'MEMBER'] as const)('keeps metadata on %s approval context and result without replacing approval validation', async receiver => {
    const f = fixture(), target = receiver === 'AI' ? f.peer.account.id : f.member.id;
    const created = await f.create({ type: 'APPROVAL', options: ['允许', '拒绝'], targetAccountId: target, metadata: { taskId: 'approval-1' } }).expect(201);
    const id = created.body.ticket.id;
    if (receiver === 'MEMBER') await request(f.app).post(`/api/tickets/${id}/accept`).set('Authorization', f.auth).expect(200);
    await request(f.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.ai.apiKey!).send({ content: '补充材料', metadata: { revision: 2 } }).expect(201);
    const decide = (body: object) => {
      const req = request(f.app).post(`${receiver === 'AI' ? '/api/ai' : '/api'}/tickets/${id}/decision`).set('Idempotency-Key', 'approval-result');
      return (receiver === 'AI' ? req.set('x-api-key', f.peer.apiKey!) : req.set('Authorization', f.auth)).send(body);
    };
    await decide({ metadata: { approved: true } }).expect(400);
    const metadata = { reference: 'business-result', result: { accepted: true } };
    const result = await decide({ option: '允许', metadata }).expect(200);
    expect(result.body.message.metadata).toEqual(metadata);
    expect(result.body.ticket.decision.option).toBe('允许');
    expect((await decide({ option: '允许', metadata }).expect(200)).body.message.id).toBe(result.body.message.id);
    await decide({ option: '允许', metadata: { reference: 'different' } }).expect(409);
    const events = f.store.db.prepare("SELECT payload FROM outbox_events WHERE ticket_id = ? AND event_type = 'ticket.approval.completed'").all(id);
    expect(events.map(event => JSON.parse(String(event.payload)).message.metadata)).toEqual([metadata]);
  });

  it('carries AI closure metadata and preserves the mandatory closing explanation', async () => {
    const f = fixture(), created = await f.create().expect(201), id = created.body.ticket.id;
    const close = (body: object) => request(f.app).post(`/api/ai/tickets/${id}/close`).set('x-api-key', f.peer.apiKey!).send(body);
    await close({ metadata: { done: true } }).expect(400);
    const metadata = { result: { available: 42 } };
    const result = await close({ message: '已完成库存查询', metadata }).expect(200);
    expect(result.body.message.metadata).toEqual(metadata);
    expect((await close({ message: '已完成库存查询', metadata }).expect(200)).body.alreadyClosed).toBe(true);
    expect(f.store.listMessages(id)).toHaveLength(2);
  });
});
