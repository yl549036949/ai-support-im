import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';

async function fixture() {
  const store = new Store(':memory:');
  seedTestData(store);
  const application = createApplication({ store, im: new MockImGateway() });
  const project = store.listProjects()[0]!;
  const login = await request(application.app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' });
  const authorization = `Bearer ${String(login.body.token)}`;
  const keyResponse = await request(application.app)
    .post(`/api/projects/${project.id}/access-keys`)
    .set('Authorization', authorization)
    .send({ name: 'Customer system' });
  return {
    application, store, project, authorization,
    accessKeyId: String(keyResponse.body.accessKey.id), projectKey: String(keyResponse.body.apiKey),
  };
}

describe('project open API', () => {
  it('manages AI robot accounts independently from webhook configurations', async () => {
    const { application, project, projectKey } = await fixture();

    const robotCreated = await request(application.app)
      .post(`/api/open/projects/${project.id}/robots`)
      .set('x-project-key', projectKey)
      .send({ username: 'customer-ai-001', displayName: '客户运维 AI' });
    expect(robotCreated.status).toBe(201);
    expect(robotCreated.body.robot).toMatchObject({ projectId: project.id, username: 'customer-ai-001', role: 'ROBOT' });
    expect(robotCreated.body.apiKey).toMatch(/^ai_/);
    expect(robotCreated.body.webhook).toBeUndefined();
    const robotId = String(robotCreated.body.robot.id);

    const webhookCreated = await request(application.app)
      .post(`/api/open/projects/${project.id}/webhooks`)
      .set('x-project-key', projectKey)
      .send({
        name: '客服回复推送', url: 'http://127.0.0.1:9201/callback', robotId,
        eventTypes: ['ticket.message.agent'], timeoutSeconds: 5, maxRetries: 5,
      });
    expect(webhookCreated.status).toBe(201);
    expect(webhookCreated.body.webhook).toMatchObject({ projectId: project.id, robotId, name: '客服回复推送' });
    expect(webhookCreated.body.signingSecret).toMatch(/^whsec_/);
    expect(webhookCreated.body.apiKey).toBeUndefined();

    const robots = await request(application.app)
      .get(`/api/open/projects/${project.id}/robots`)
      .set('x-project-key', projectKey);
    expect(robots.body.robots.some((item: { id: string }) => item.id === robotId)).toBe(true);

    const webhookId = String(webhookCreated.body.webhook.id);
    const webhookUpdated = await request(application.app)
      .patch(`/api/open/projects/${project.id}/webhooks/${webhookId}`)
      .set('x-project-key', projectKey)
      .send({ status: 'DISABLED', maxRetries: 1 });
    expect(webhookUpdated.body.webhook).toMatchObject({ status: 'DISABLED', maxRetries: 1 });

    const robotUpdated = await request(application.app)
      .patch(`/api/open/projects/${project.id}/robots/${robotId}`)
      .set('x-project-key', projectKey)
      .send({ displayName: '客户运维 AI 新名称' });
    expect(robotUpdated.body.robot).toMatchObject({ displayName: '客户运维 AI 新名称' });

    await request(application.app)
      .patch(`/api/open/projects/${project.id}/robots/${robotId}`)
      .set('x-project-key', projectKey)
      .send({ username: 'renamed-customer-ai', displayName: '尝试改号' })
      .expect(400);
  });

  it('isolates project keys and permanently deletes an access key', async () => {
    const { application, store, project, projectKey, accessKeyId, authorization } = await fixture();
    const otherProject = store.createProject({ name: '其他项目', idleTimeoutMinutes: 20 });

    await request(application.app)
      .get(`/api/open/projects/${otherProject.id}/robots`)
      .set('x-project-key', projectKey)
      .expect(403);

    await request(application.app)
      .delete(`/api/projects/${project.id}/access-keys/${accessKeyId}`)
      .set('Authorization', authorization)
      .expect(204);

    await request(application.app)
      .get(`/api/open/projects/${project.id}/robots`)
      .set('x-project-key', projectKey)
      .expect(401);

    const keys = await request(application.app)
      .get(`/api/projects/${project.id}/access-keys`)
      .set('Authorization', authorization);
    expect(keys.body.accessKeys).toHaveLength(0);
  });
});
