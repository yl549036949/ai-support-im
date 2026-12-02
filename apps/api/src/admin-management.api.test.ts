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
  const login = await request(application.app).post('/api/auth/login').send({
    username: 'admin', password: 'admin123',
  });
  return { application, store, authorization: `Bearer ${String(login.body.token)}` };
}

describe('admin project and account management', () => {
  it('creates and edits projects without exposing a project code', async () => {
    const { application, authorization } = await fixture();
    const created = await request(application.app)
      .post('/api/projects')
      .set('Authorization', authorization)
      .send({ name: '智能运维平台', idleTimeoutMinutes: 20 });

    expect(created.status).toBe(201);
    expect(created.body.project).toMatchObject({ name: '智能运维平台', idleTimeoutMinutes: 20 });
    expect(created.body.project.code).toBeUndefined();

    const updated = await request(application.app)
      .patch(`/api/projects/${String(created.body.project.id)}`)
      .set('Authorization', authorization)
      .send({ name: '智能运维中心', idleTimeoutMinutes: 30 });
    expect(updated.body.project).toMatchObject({ name: '智能运维中心', idleTimeoutMinutes: 30 });
  });

  it('edits accounts and repeatedly reveals encrypted robot API keys', async () => {
    const { application, store, authorization } = await fixture();
    const project = store.listProjects()[0]!;
    const created = await request(application.app)
      .post(`/api/projects/${project.id}/accounts`)
      .set('Authorization', authorization)
      .send({ username: 'managed-ai', displayName: '受管 AI', role: 'ROBOT' });
    const accountId = String(created.body.account.id);
    const apiKey = String(created.body.apiKey);

    const firstReveal = await request(application.app)
      .get(`/api/projects/${project.id}/accounts/${accountId}/api-key`)
      .set('Authorization', authorization);
    const secondReveal = await request(application.app)
      .get(`/api/projects/${project.id}/accounts/${accountId}/api-key`)
      .set('Authorization', authorization);
    expect(firstReveal.body.apiKey).toBe(apiKey);
    expect(secondReveal.body.apiKey).toBe(apiKey);

    const updated = await request(application.app)
      .patch(`/api/projects/${project.id}/accounts/${accountId}`)
      .set('Authorization', authorization)
      .send({ displayName: '已编辑 AI', status: 'DISABLED' });
    expect(updated.body.account).toMatchObject({ displayName: '已编辑 AI', status: 'DISABLED' });

    await request(application.app)
      .patch(`/api/projects/${project.id}/accounts/${accountId}`)
      .set('Authorization', authorization)
      .send({ username: 'renamed-ai', displayName: '尝试改号' })
      .expect(400);
    expect(store.getAccount(accountId)?.username).toBe('managed-ai');
  });

  it('deletes accounts while preserving ticket history and only deletes projects without accounts', async () => {
    const { application, store, authorization } = await fixture();
    const projectResponse = await request(application.app)
      .post('/api/projects')
      .set('Authorization', authorization)
      .send({ name: '可删除项目', idleTimeoutMinutes: 20 })
      .expect(201);
    const projectId = String(projectResponse.body.project.id);

    const robotResponse = await request(application.app)
      .post(`/api/projects/${projectId}/accounts`)
      .set('Authorization', authorization)
      .send({ username: 'delete-me-ai', displayName: '待删除 AI', role: 'ROBOT' })
      .expect(201);
    const robotId = String(robotResponse.body.account.id);
    const apiKey = String(robotResponse.body.apiKey);

    const agentResponse = await request(application.app)
      .post(`/api/projects/${projectId}/accounts`)
      .set('Authorization', authorization)
      .send({ username: 'delete-me-agent', displayName: '待删除客服', role: 'AGENT', password: '123456' })
      .expect(201);
    const agentId = String(agentResponse.body.account.id);

    const ticketResponse = await request(application.app)
      .post(`/api/ai/projects/${projectId}/tickets`)
      .set('x-api-key', apiKey)
      .send({ title: '保留历史', content: '账号删除后仍应保留该工单' })
      .expect(201);

    const blocked = await request(application.app)
      .delete(`/api/projects/${projectId}`)
      .set('Authorization', authorization)
      .expect(409);
    expect(blocked.body.code).toBe('PROJECT_HAS_ACCOUNTS');

    await request(application.app)
      .delete(`/api/projects/${projectId}/accounts/${robotId}`)
      .set('Authorization', authorization)
      .expect(204);
    expect(store.getAccount(robotId)).toBeNull();
    expect(store.listTickets({ projectId })).toEqual([
      expect.objectContaining({ id: String(ticketResponse.body.ticket.id), robotName: '待删除 AI' }),
    ]);
    await request(application.app)
      .post(`/api/ai/projects/${projectId}/tickets`)
      .set('x-api-key', apiKey)
      .send({ title: '应失败', content: '已删除账号不应继续调用' })
      .expect(401);

    await request(application.app)
      .delete(`/api/projects/${projectId}/accounts/${agentId}`)
      .set('Authorization', authorization)
      .expect(204);
    await request(application.app).post('/api/auth/login')
      .send({ username: 'delete-me-agent', password: '123456' })
      .expect(401);

    const accounts = await request(application.app)
      .get(`/api/projects/${projectId}/accounts`)
      .set('Authorization', authorization)
      .expect(200);
    expect(accounts.body.accounts).toHaveLength(0);

    await request(application.app)
      .delete(`/api/projects/${projectId}`)
      .set('Authorization', authorization)
      .expect(204);
    expect(store.getProject(projectId)).toBeNull();
    expect(store.listTickets({ projectId })).toHaveLength(0);
  });

  it('uses one login endpoint and returns the account role for routing', async () => {
    const { application } = await fixture();
    const admin = await request(application.app).post('/api/auth/login')
      .send({ username: 'admin', password: 'admin123' })
      .expect(200);
    const agent = await request(application.app).post('/api/auth/login')
      .send({ username: 'kefu1', password: '123456' })
      .expect(200);
    expect(admin.body.account.role).toBe('ADMIN');
    expect(agent.body.account.role).toBe('AGENT');
    await request(application.app).post('/api/auth/login')
      .send({ username: 'kefu1', password: 'wrong-password' })
      .expect(401);
  });
});
