import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import { MockImGateway } from './openim.js';
import { createApplication } from './server.js';
import { WebhookDispatcher } from './webhooks.js';

describe('webhook management API', () => {
  it('creates, lists, tests and inspects a project webhook', async () => {
    const store = new Store(':memory:');
    seedTestData(store);
    const project = store.listProjects()[0]!;
    const fetchMock = vi.fn(async () => new Response('{"received":true}', { status: 200 })) as unknown as typeof fetch;
    const application = createApplication({
      store, im: new MockImGateway(), webhookDispatcher: new WebhookDispatcher(store, fetchMock),
    });
    const login = await request(application.app).post('/api/auth/login').send({ username: 'admin', password: 'admin123' });
    const authorization = `Bearer ${String(login.body.token)}`;

    const created = await request(application.app)
      .post(`/api/projects/${project.id}/webhooks`)
      .set('Authorization', authorization)
      .send({
        name: 'Primary agent', url: 'http://127.0.0.1:9999/callback',
        eventTypes: ['ticket.message.agent', 'ticket.closed.timeout'], timeoutSeconds: 3, maxRetries: 2,
      });

    expect(created.status).toBe(201);
    expect(created.body.signingSecret).toMatch(/^whsec_/);
    expect(created.body.webhook).toMatchObject({ name: 'Primary agent', status: 'ACTIVE', maxRetries: 2 });
    expect(created.body.webhook.signingSecretEncrypted).toBeUndefined();

    const webhookId = String(created.body.webhook.id);
    const listed = await request(application.app)
      .get(`/api/projects/${project.id}/webhooks`)
      .set('Authorization', authorization);
    expect(listed.body.webhooks).toHaveLength(1);

    const tested = await request(application.app)
      .post(`/api/projects/${project.id}/webhooks/${webhookId}/test`)
      .set('Authorization', authorization);
    expect(tested.status).toBe(200);
    expect(tested.body.delivery.status).toBe('DELIVERED');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const deliveries = await request(application.app)
      .get(`/api/projects/${project.id}/webhooks/${webhookId}/deliveries`)
      .set('Authorization', authorization);
    expect(deliveries.body.deliveries).toMatchObject([{ status: 'DELIVERED', eventType: 'webhook.test' }]);
  });
});
