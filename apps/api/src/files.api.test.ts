import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io as connect } from 'socket.io-client';
import { Store } from './db.js';
import { createApplication } from './server.js';
import { MEBIBYTE } from './files.js';
import { allPermissions } from './permissions.js';
import { WebhookDispatcher, encryptSigningSecret } from './webhooks.js';
import { storedZip } from './test-support/zip.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'attachments-api-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const store = new Store(':memory:'); store.initializeAdministrator({ username: 'files-admin', password: 'files-password' });
  const project = store.createProject({ name: '附件项目', idleTimeoutMinutes: 999 });
  const other = store.createProject({ name: '隔离项目', idleTimeoutMinutes: 999 });
  const ai = store.createAccount({ projectId: project.id, role: 'ROBOT', username: 'file-ai', displayName: '文件 AI' });
  const member = store.createAccount({ projectId: project.id, role: 'AGENT', username: 'file-member', displayName: '文件成员', password: 'files-password' }).account;
  const peer = store.createAccount({ projectId: project.id, role: 'AGENT', username: 'file-peer', displayName: '另一成员', password: 'files-password' }).account;
  const outsider = store.createAccount({ projectId: other.id, role: 'ROBOT', username: 'outside-ai', displayName: '其他 AI' });
  const auth = `Bearer ${store.createSession(member.id).token}`, peerAuth = `Bearer ${store.createSession(peer.id).token}`;
  const adminAuth = `Bearer ${store.createSession(store.getAccountByUsername('files-admin')!.id).token}`;
  const fetchMock = vi.fn(async (_url: Parameters<typeof fetch>[0], _options?: Parameters<typeof fetch>[1]) => new Response('ok'));
  const application = createApplication({ store, uploadDirectory: directory, webhookDispatcher: new WebhookDispatcher(store, fetchMock) });
  cleanups.push(() => { store.db.close(); });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const upload = (name = '工作说明.md', data: Buffer = Buffer.from('# 工作材料\n请核对数据。'), key?: string) => {
    const req = request(application.app).post(`/api/ai/projects/${project.id}/files`).set('x-api-key', ai.apiKey!);
    if (key) req.set('Idempotency-Key', key);
    return req.attach('file', data, name);
  };
  const create = (ids: string[] = [], type = 'CHAT', key?: string) => {
    const req = request(application.app).post(`/api/ai/projects/${project.id}/tickets`).set('x-api-key', ai.apiKey!);
    if (key) req.set('Idempotency-Key', key);
    return req.send({ title: '附件协作', content: '请查看附件', targetAccountId: member.id, type, ...(type === 'APPROVAL' ? { options: ['通过', '拒绝'] } : {}), attachmentIds: ids });
  };
  const change = (id: string, permissions: string[]) => {
    const role = store.roles.create({ name: `文件角色-${id}`, roleType: store.getAccount(id)!.role === 'ROBOT' ? 'AI' : 'MEMBER', permissions });
    store.updateAccount(id, project.id, { roleId: role.id });
  };
  return { ...application, directory, project, other, ai, member, peer, outsider, auth, peerAuth, adminAuth, upload, create, change, fetchMock };
}

describe('work-file transfer', () => {
  it('transfers Chinese-named files both ways, supports file-only messages and returns attachments in live events and webhooks', async () => {
    const f = fixture();
    const hook = f.store.createWebhook({ projectId: f.project.id, name: '附件通知', url: 'https://example.test/hook', eventTypes: ['ticket.message.agent'], timeoutSeconds: 5, maxRetries: 0, signingSecretEncrypted: encryptSigningSecret('test-signing-secret') });
    const uploaded = await f.upload().expect(201), file = uploaded.body.file;
    expect(file).toMatchObject({ name: '工作说明.md', extension: 'md', mimeType: 'text/markdown' });
    expect(file.sha256).toMatch(/^[a-f0-9]{64}$/); expect(JSON.stringify(file)).not.toMatch(/storageKey|ownerId|directory/);
    const created = await f.create([file.id]).expect(201), ticket = created.body.ticket;
    expect(created.body.message.attachments[0].id).toBe(file.id);
    await request(f.app).get(`/api/files/${file.id}/download`).set('Authorization', f.auth).expect('Content-Disposition', /attachment/).expect(200);
    await request(f.app).post(`/api/tickets/${ticket.id}/accept`).set('Authorization', f.auth).expect(200);
    const answer = await request(f.app).post(`/api/projects/${f.project.id}/files`).set('Authorization', f.auth).attach('file', Buffer.from('name,total\n订单,42\n'), '核对结果.csv').expect(201);
    await new Promise<void>(resolve => f.httpServer.listen(0, '127.0.0.1', resolve));
    const address = f.httpServer.address(); if (!address || typeof address === 'string') throw new Error('Missing port');
    const socket = connect(`http://127.0.0.1:${address.port}`, { auth: { token: f.auth.slice(7) }, transports: ['websocket'], autoConnect: false });
    cleanups.push(() => { socket.disconnect(); });
    await new Promise<void>(resolve => { socket.once('connect', resolve); socket.connect(); });
    const event = new Promise<{ message: { attachments: { id: string }[] } }>((resolve, reject) => { const timer = setTimeout(() => reject(new Error('Missing file event')), 2000); socket.once('message.created', value => { clearTimeout(timer); resolve(value); }); });
    const sent = await request(f.app).post(`/api/tickets/${ticket.id}/messages`).set('Authorization', f.auth).set('Idempotency-Key', 'send-result')
      .send({ attachmentIds: [answer.body.file.id] }).expect(201);
    expect((await event).message.attachments[0]?.id).toBe(answer.body.file.id);
    const downloaded = await request(f.app).get(`/api/ai/files/${answer.body.file.id}/download`).set('x-api-key', f.ai.apiKey!).expect(200);
    expect(downloaded.text).toContain('订单,42');
    const retry = await request(f.app).post(`/api/tickets/${ticket.id}/messages`).set('Authorization', f.auth).set('Idempotency-Key', 'send-result').send({ attachmentIds: [answer.body.file.id] }).expect(201);
    expect(retry.body.message.id).toBe(sent.body.message.id); expect(f.store.listMessages(ticket.id)).toHaveLength(2);
    expect(f.store.getTicketView(ticket.id)?.lastMessage).toBe('[文件] 核对结果.csv');
    await f.webhookDispatcher.dispatchDue();
    expect(f.store.listWebhookDeliveries(hook.id)).toHaveLength(1);
    const payload = JSON.parse(String(f.fetchMock.mock.calls[0]?.[1]?.body));
    expect(payload.data.message.attachments[0].downloadPath).toBe(`/api/ai/files/${answer.body.file.id}/download`);
  });

  it('deduplicates uploads and ticket creation and rolls back invalid mixed attachment references', async () => {
    const f = fixture(); const first = await f.upload('same.txt', Buffer.from('first'), 'upload-one').expect(201);
    const repeated = await f.upload('same.txt', Buffer.from('first'), 'upload-one').expect(200);
    expect(repeated.body.file.id).toBe(first.body.file.id);
    await f.create([first.body.file.id, '00000000-0000-4000-8000-000000000000']).expect(404);
    expect(f.store.files.get(first.body.file.id)?.state).toBe('READY'); expect(f.store.listTickets({})).toHaveLength(0);
    const created = await f.create([first.body.file.id], 'CHAT', 'ticket-one').expect(201);
    const repeatedTicket = await f.create([first.body.file.id], 'CHAT', 'ticket-one').expect(201);
    expect(repeatedTicket.body.ticket.id).toBe(created.body.ticket.id); expect(f.store.listTickets({})).toHaveLength(1);
    await request(f.app).post(`/api/ai/projects/${f.project.id}/tickets`).set('x-api-key', f.ai.apiKey!).set('Idempotency-Key', 'ticket-one').send({ title: '不同内容', content: '不同内容', targetAccountId: f.member.id }).expect(409);
    await f.create([first.body.file.id]).expect(409);
  });

  it('enforces current file permissions, private staging, project isolation and transfer visibility', async () => {
    const f = fixture(), staged = await f.upload().expect(201), id = staged.body.file.id;
    await request(f.app).get(`/api/files/${id}/download`).set('Authorization', f.auth).expect(404);
    const created = await f.create([id]).expect(201), ticketId = created.body.ticket.id;
    await request(f.app).get(`/api/files/${id}/download`).set('Authorization', f.peerAuth).expect(403);
    await request(f.app).get(`/api/ai/files/${id}/download`).set('x-api-key', f.outsider.apiKey!).expect(404);
    await request(f.app).get(`/api/ai/files/${id}/download`).expect(401);
    await request(f.app).post(`/api/tickets/${ticketId}/accept`).set('Authorization', f.auth).expect(200);
    await request(f.app).post(`/api/tickets/${ticketId}/transfer`).set('Authorization', f.auth).send({ targetAccountId: f.peer.id }).expect(200);
    await request(f.app).get(`/api/files/${id}/download`).set('Authorization', f.auth).expect(403);
    await request(f.app).get(`/api/files/${id}/download`).set('Authorization', f.peerAuth).expect(200);
    f.change(f.peer.id, ['ticket.read']);
    await request(f.app).get(`/api/files/${id}/download`).set('Authorization', f.peerAuth).expect(403);
    f.change(f.ai.account.id, ['ai.read']); await f.upload().expect(403);
    await f.create([], 'CHAT', 'new-denied').expect(403);
  });

  it('supports approval evidence without allowing free-text notes for ordinary options', async () => {
    const f = fixture(), upload = await f.upload().expect(201), created = await f.create([upload.body.file.id], 'APPROVAL').expect(201), id = created.body.ticket.id;
    await request(f.app).post(`/api/tickets/${id}/accept`).set('Authorization', f.auth).expect(200);
    const evidence = await request(f.app).post(`/api/projects/${f.project.id}/files`).set('Authorization', f.auth).attach('file', Buffer.from('已核对'), '核对.txt').expect(201);
    await request(f.app).post(`/api/tickets/${id}/decision`).set('Authorization', f.auth).send({ option: '通过', input: '不允许的文字', attachmentIds: [evidence.body.file.id] }).expect(409);
    expect(f.store.files.get(evidence.body.file.id)?.state).toBe('READY');
    const decision = await request(f.app).post(`/api/tickets/${id}/decision`).set('Authorization', f.auth).send({ option: '通过', attachmentIds: [evidence.body.file.id] }).expect(200);
    expect(decision.body.message.attachments[0].id).toBe(evidence.body.file.id); expect(decision.body.ticket.status).toBe('CLOSED_MANUAL');
    const laterFile = await f.upload('later.txt', Buffer.from('another work file')).expect(201);
    await request(f.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.ai.apiKey!).send({ attachmentIds: [laterFile.body.file.id] }).expect(409);
    expect(f.store.files.get(laterFile.body.file.id)?.state).toBe('READY');
    await request(f.app).get(`/api/ai/files/${evidence.body.file.id}/download`).set('x-api-key', f.ai.apiKey!).expect(200);
  });

  it('stages files with file.send alone and checks collaboration permissions when sending', async () => {
    const f = fixture(), created = await f.create().expect(201), id = created.body.ticket.id;
    await request(f.app).post(`/api/tickets/${id}/accept`).set('Authorization', f.auth).expect(200);
    f.change(f.ai.account.id, ['file.send']);
    const staged = await f.upload('AI资料.txt', Buffer.from('只上传，等待发送')).expect(201);
    await f.create([staged.body.file.id]).expect(403);
    await request(f.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.ai.apiKey!).send({ attachmentIds: [staged.body.file.id] }).expect(403);
    expect(f.store.files.get(staged.body.file.id)?.state).toBe('READY');
    f.store.roles.update(f.store.getAccount(f.ai.account.id)!.roleId!, { permissions: ['ai.reply', 'file.send'] });
    await request(f.app).post(`/api/ai/tickets/${id}/messages`).set('x-api-key', f.ai.apiKey!).send({ attachmentIds: [staged.body.file.id] }).expect(201);

    f.change(f.member.id, ['chat.reply', 'file.send']);
    const answer = await request(f.app).post(`/api/projects/${f.project.id}/files`).set('Authorization', f.auth).attach('file', Buffer.from('成员回复附件'), '回复.txt').expect(201);
    await request(f.app).post(`/api/tickets/${id}/messages`).set('Authorization', f.auth).send({ attachmentIds: [answer.body.file.id] }).expect(201);
    await request(f.app).post(`/api/ai/projects/${f.other.id}/files`).set('x-api-key', f.ai.apiKey!).attach('file', Buffer.from('隔离'), '隔离.txt').expect(403);
    await request(f.app).post(`/api/ai/projects/${f.project.id}/files`).attach('file', Buffer.from('未登录'), '未登录.txt').expect(401);
  });

  it('keeps the per-message attachment limit separate from temporary uploads', async () => {
    const f = fixture(), ids: string[] = [];
    for (let index = 0; index < 6; index++) {
      const result = await f.upload(`暂存-${index}.txt`, Buffer.from(`材料 ${index}`)).expect(201);
      ids.push(result.body.file.id);
    }
    expect(f.store.files.usage().files).toBe(6);
    await f.create(ids).expect(400);
    expect(ids.every(id => f.store.files.get(id)?.state === 'READY')).toBe(true);
  });

  it('cleans abandoned uploads, retains sent files on closure, and durably removes files when the project is deleted', async () => {
    const f = fixture(), abandoned = await f.upload().expect(201), retained = await f.upload('留存.md').expect(201);
    const temporary = f.store.files.get(abandoned.body.file.id)!;
    expect((Date.parse(temporary.expiresAt!) - Date.parse(temporary.createdAt)) / 3600000).toBeCloseTo(24, 3);
    const abandonedPath = f.fileStorage.path(f.store.files.get(abandoned.body.file.id)!.storageKey);
    const retainedPath = f.fileStorage.path(f.store.files.get(retained.body.file.id)!.storageKey);
    const ticket = await f.create([retained.body.file.id]).expect(201);
    await request(f.app).post(`/api/ai/tickets/${ticket.body.ticket.id}/close`).set('x-api-key', f.ai.apiKey!).send({ message: '验收完成' }).expect(200);
    f.store.db.prepare('UPDATE files SET expires_at = ? WHERE id = ?').run('2000-01-01', abandoned.body.file.id);
    await request(f.app).get(`/api/ai/files/${abandoned.body.file.id}/download`).set('x-api-key', f.ai.apiKey!).expect(410);
    await f.create([abandoned.body.file.id]).expect(410);
    await f.fileStorage.clean(); expect(existsSync(abandonedPath)).toBe(false); expect(existsSync(retainedPath)).toBe(true);
    await request(f.app).delete(`/api/ai/files/${retained.body.file.id}`).set('x-api-key', f.ai.apiKey!).expect(409);
    for (const account of f.store.listAccounts(f.project.id)) f.store.deleteAccount(account.id, f.project.id);
    expect(f.store.deleteProject(f.project.id)).toBe('DELETED');
    await f.fileStorage.clean(); expect(existsSync(retainedPath)).toBe(false); expect(f.store.files.usage().bytes).toBe(0);
  });

  it.each(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'])('checks %s containers instead of trusting the extension', async extension => {
    const f = fixture(), office: Record<string, string> = { docx: 'word/document.xml', xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };
    const odf: Record<string, string> = { odt: 'text', ods: 'spreadsheet', odp: 'presentation' };
    const data = office[extension] ? storedZip({ '[Content_Types].xml': '<Types/>', [office[extension]!]: '<root/>' }) : storedZip({ mimetype: `application/vnd.oasis.opendocument.${odf[extension]}`, 'content.xml': '<root/>' });
    await f.upload(`valid.${extension}`, data).expect(201);
    await f.upload(`invalid.${extension}`, Buffer.from('not an office document')).expect(400);
  });

  it('rejects executable disguises, forbidden types, empty files and multiple form fields without leaking quota', async () => {
    const f = fixture();
    for (const [name, body] of [['wrong.xlsx', Buffer.from('not zip')], ['wrong.pdf', Buffer.from('not PDF')], ['bad.txt', Buffer.from([0x4d, 0x5a, 0, 0])], ['run.exe', Buffer.from('MZ')], ['empty.md', Buffer.alloc(0)]] as const) await f.upload(name, body).expect(400);
    await request(f.app).post(`/api/ai/projects/${f.project.id}/files`).set('x-api-key', f.ai.apiKey!).attach('file', Buffer.from('a'), 'a.txt').attach('file', Buffer.from('b'), 'b.txt').expect(400);
    expect(f.store.files.usage()).toEqual({ bytes: 0, files: 0 });
  });

  it('accepts exactly 50 MiB and rejects 50 MiB plus one byte', async () => {
    const f = fixture(), data = Buffer.alloc(50 * MEBIBYTE, 'a');
    const accepted = await f.upload('五十MB.txt', data).expect(201); expect(accepted.body.file.size).toBe(50 * MEBIBYTE);
    await f.upload('超过五十MB.txt', Buffer.concat([data, Buffer.from('b')])).expect(413);
    expect(f.store.files.usage().files).toBe(1);
  }, 30000);

  it('lets only admins edit settings and enforces attachment count and storage quota', async () => {
    const f = fixture(), settings = f.store.files.settings();
    await request(f.app).patch('/api/settings/files').set('Authorization', f.auth).send(settings).expect(403);
    await request(f.app).patch('/api/settings/files').set('Authorization', f.adminAuth).send({ ...settings, allowedExtensions: ['exe'] }).expect(400);
    const one = await f.upload('one.txt', Buffer.from('one')).expect(201), two = await f.upload('two.txt', Buffer.from('two')).expect(201);
    await request(f.app).patch('/api/settings/files').set('Authorization', f.adminAuth).send({ ...settings, maxFilesPerMessage: 1 }).expect(200);
    await f.create([one.body.file.id, two.body.file.id]).expect(400);
    expect(f.store.files.get(one.body.file.id)?.state).toBe('READY');
    f.store.files.discard(one.body.file.id); f.store.files.discard(two.body.file.id); await f.fileStorage.clean();
    f.store.files.updateSettings({ ...settings, maxFileSizeMb: 1, totalQuotaMb: 1 });
    await f.upload('quota.txt', Buffer.alloc(MEBIBYTE, 'a')).expect(201); await f.upload().expect(507);
  });

  it('preserves restricted roles and adds file rights only to formerly full roles during upgrade', () => {
    const dir = mkdtempSync(join(tmpdir(), 'file-role-upgrade-')); cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'roles.sqlite'), first = new Store(path), full = first.roles.list('MEMBER')[0]!;
    first.roles.update(full.id, { permissions: allPermissions('MEMBER').filter(key => !key.startsWith('file.')) });
    const restricted = first.roles.create({ name: '受限角色', roleType: 'MEMBER', permissions: ['ticket.read'] });
    first.db.prepare('DELETE FROM permission_migrations WHERE name = ?').run('file-permissions-v1'); first.db.close();
    const migrated = new Store(path); expect(migrated.roles.get(full.id)?.permissions).toContain('file.send'); expect(migrated.roles.get(restricted.id)?.permissions).toEqual(['ticket.read']); migrated.db.close();
  });
});
