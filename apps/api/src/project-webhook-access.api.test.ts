import { afterEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';
import { WebhookDispatcher, signWebhookPayload, verifyWebhookSignature } from './webhooks.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())); });

async function fixture() {
  const store = new Store(':memory:');
  store.initializeAdministrator({ username: 'test-admin', password: 'admin-password' });
  const application = createApplication({ store, im: new MockImGateway(), webhookDispatcher: new WebhookDispatcher(store, async () => new Response('ok')) });
  cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
  const project = store.createProject({ name: 'Webhook 所属项目', idleTimeoutMinutes: 20 });
  const otherProject = store.createProject({ name: '其他项目', idleTimeoutMinutes: 20 });
  const key = store.createProjectAccessKey(project.id, 'Owner');
  const otherKey = store.createProjectAccessKey(otherProject.id, 'Other');
  const robot = store.createAccount({ projectId: project.id, username: 'test-ai', displayName: '测试 AI', role: 'ROBOT' });
  const agent = store.createAccount({ projectId: project.id, username: 'test-agent', displayName: '测试客服', role: 'AGENT', password: 'agent-password' }).account;
  const admin = await request(application.app).post('/api/auth/login').send({ username: 'test-admin', password: 'admin-password' }).expect(200);
  const created = await request(application.app).post(`/api/open/projects/${project.id}/webhooks`).set('x-project-key', key.apiKey)
    .send({ name: 'Webhook 配置', url: 'https://example.com/hooks', eventTypes: ['ticket.created'] }).expect(201);
  const webhookId = String(created.body.webhook.id);
  const path = `/api/open/projects/${project.id}/webhooks/${webhookId}`;
  const adminPath = `/api/projects/${project.id}/webhooks/${webhookId}`;
  return { ...application, project, otherProject, key, otherKey, robot, agent, webhookId, path, adminPath,
    signingSecret: String(created.body.signingSecret), authorization: `Bearer ${String(admin.body.token)}` };
}

describe('webhook deletion and repeatable signing-secret access', () => {
  it('reveals the original secret repeatedly to the owner project and administrator without rotating or leaking it in lists', async () => {
    const { app, store, project, key, webhookId, path, adminPath, signingSecret, authorization } = await fixture();
    const initial = store.getWebhook(webhookId);
    for (let index = 0; index < 2; index++) {
      const projectReveal = await request(app).get(`${path}/signing-secret`).set('x-project-key', key.apiKey).expect(200);
      const adminReveal = await request(app).get(`${adminPath}/signing-secret`).set('Authorization', authorization).expect(200);
      for (const response of [projectReveal, adminReveal]) {
        expect(response.body).toEqual({ signingSecret });
        expect(response.headers['cache-control']).toBe('no-store');
      }
    }
    expect(store.getWebhook(webhookId)).toEqual(initial);
    const encrypted = store.getWebhookSigningSecretEncrypted(webhookId, project.id);
    expect(encrypted).not.toBe(signingSecret); expect(encrypted).not.toContain(signingSecret);
    expect(store.getWebhookSigningSecretEncrypted(webhookId, 'wrong-project')).toBeNull();
    for (const [url, headers] of [
      [`/api/open/projects/${project.id}/webhooks`, { 'x-project-key': key.apiKey }],
      [path, { 'x-project-key': key.apiKey }],
      [`/api/projects/${project.id}/webhooks`, { Authorization: authorization }],
    ] as const) {
      const listed = await request(app).get(url).set(headers).expect(200);
      expect(JSON.stringify(listed.body)).not.toContain(signingSecret);
      expect(JSON.stringify(listed.body)).not.toContain('signing_secret_encrypted');
    }
    await request(app).patch(path).set('x-project-key', key.apiKey).send({ name: '新名称', status: 'DISABLED' }).expect(200);
    const disabledReveal = await request(app).get(`${path}/signing-secret`).set('x-project-key', key.apiKey).expect(200);
    expect(disabledReveal.body.signingSecret).toBe(signingSecret);
    expect(verifyWebhookSignature(disabledReveal.body.signingSecret, '123', '{"test":true}', signWebhookPayload(signingSecret, '123', '{"test":true}'))).toBe(true);
  });

  it('rejects missing, AI, foreign, and mismatched project keys for both secret access and deletion', async () => {
    const { app, store, project, otherProject, key, otherKey, robot, webhookId, path } = await fixture();
    for (const [method, suffix] of [['get', '/signing-secret'], ['delete', '']] as const) {
      await request(app)[method](path + suffix).expect(401);
      await request(app)[method](path + suffix).set('x-api-key', robot.apiKey!).expect(401);
      await request(app)[method](path + suffix).set('x-project-key', robot.apiKey!).expect(401);
      await request(app)[method](path + suffix).set('x-project-key', otherKey.apiKey).expect(403);
      await request(app)[method](`/api/open/projects/${otherProject.id}/webhooks/${webhookId}${suffix}`).set('x-project-key', key.apiKey).expect(403);
      await request(app)[method](`/api/open/projects/${otherProject.id}/webhooks/${webhookId}${suffix}`).set('x-project-key', otherKey.apiKey)
        .expect(404).expect(response => expect(response.body.code).toBe('WEBHOOK_NOT_FOUND'));
    }
    expect(store.getWebhook(webhookId)?.projectId).toBe(project.id);
  });

  it.each(['ACTIVE', 'DISABLED'] as const)('deletes %s webhooks and delivery records while retaining tickets and unrelated configurations', async status => {
    const { app, store, project, key, robot, webhookId, path } = await fixture();
    const ticket = store.createTicket({ projectId: project.id, robotId: robot.account.id, title: '保留工单', content: '推送删除不影响工单' });
    const pending = store.listWebhookDeliveries(webhookId);
    expect(pending).toHaveLength(1);
    store.updateWebhook(webhookId, { status });
    const sibling = await request(app).post(`/api/open/projects/${project.id}/webhooks`).set('x-project-key', key.apiKey)
      .send({ name: '其他配置', url: 'https://example.com/other', eventTypes: ['ticket.created'] }).expect(201);
    const deleted = await request(app).delete(path).set('x-project-key', key.apiKey).expect(204);
    expect(deleted.text).toBe('');
    expect(store.getWebhook(webhookId)).toBeNull();
    expect(store.getWebhookSigningSecretEncrypted(webhookId, project.id)).toBeNull();
    expect(store.getWebhookDelivery(pending[0]!.id)).toBeNull();
    expect(store.getTicket(ticket.ticket.id)).not.toBeNull();
    expect(store.listMessages(ticket.ticket.id)[0]?.content).toBe('推送删除不影响工单');
    expect(store.getAccount(robot.account.id)).not.toBeNull();
    expect(store.getWebhook(sibling.body.webhook.id)).not.toBeNull();
    const next = store.createTicket({ projectId: project.id, robotId: robot.account.id, title: '后续工单', content: '只向保留配置产生投递' });
    expect(store.listWebhookDeliveries(webhookId)).toEqual([]);
    expect(store.listWebhookDeliveries(sibling.body.webhook.id)[0]?.ticketId).toBe(next.ticket.id);
    for (const [method, suffix] of [['get', ''], ['get', '/signing-secret'], ['delete', '']] as const) {
      await request(app)[method](path + suffix).set('x-project-key', key.apiKey)
        .expect(404).expect(response => expect(response.body.code).toBe('WEBHOOK_NOT_FOUND'));
    }
  });

  it('restricts administrator routes to admins and preserves project scoping on secret reads', async () => {
    const { app, otherProject, key, webhookId, adminPath, authorization } = await fixture();
    const agentLogin = await request(app).post('/api/auth/login').send({ username: 'test-agent', password: 'agent-password' }).expect(200);
    for (const [method, suffix] of [['get', '/signing-secret'], ['delete', '']] as const) {
      await request(app)[method](adminPath + suffix).expect(401);
      await request(app)[method](adminPath + suffix).set('x-project-key', key.apiKey).expect(401);
      await request(app)[method](adminPath + suffix).set('Authorization', `Bearer ${String(agentLogin.body.token)}`).expect(403);
    }
    await request(app).get(`/api/projects/${otherProject.id}/webhooks/${webhookId}/signing-secret`).set('Authorization', authorization).expect(404);
    await request(app).delete(adminPath).set('Authorization', authorization).expect(204);
    await request(app).get(`${adminPath}/signing-secret`).set('Authorization', authorization).expect(404);
  });

  it('blocks deleted project keys from revealing secrets or deleting configurations', async () => {
    const { app, store, project, key, webhookId, path } = await fixture();
    store.deleteProjectAccessKey(key.accessKey.id, project.id);
    await request(app).get(`${path}/signing-secret`).set('x-project-key', key.apiKey).expect(401);
    await request(app).delete(path).set('x-project-key', key.apiKey).expect(401);
    expect(store.getWebhook(webhookId)).not.toBeNull();
  });
});
