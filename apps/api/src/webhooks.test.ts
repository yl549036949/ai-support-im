import { describe, expect, it, vi } from 'vitest';
import { Store } from './db.js';
import { seedTestData } from './test-support/fixtures.js';
import {
  createSigningSecret, decryptSigningSecret, encryptSigningSecret, signWebhookPayload,
  verifyWebhookSignature, WebhookDispatcher,
} from './webhooks.js';

function fixture() {
  const store = new Store(':memory:');
  seedTestData(store);
  const project = store.listProjects()[0]!;
  const accounts = store.listAccounts(project.id);
  const robot = accounts.find(account => account.role === 'ROBOT')!;
  const agent = accounts.find(account => account.role === 'AGENT')!;
  return { store, project, robot, agent };
}

describe('webhook delivery', () => {
  it('encrypts secrets and verifies HMAC signatures', () => {
    const secret = createSigningSecret();
    const encrypted = encryptSigningSecret(secret);
    const signature = signWebhookPayload(secret, '123', '{"ok":true}');

    expect(encrypted).not.toContain(secret);
    expect(decryptSigningSecret(encrypted)).toBe(secret);
    expect(verifyWebhookSignature(secret, '123', '{"ok":true}', signature)).toBe(true);
    expect(verifyWebhookSignature(secret, '123', '{"ok":false}', signature)).toBe(false);
  });

  it('delivers subscribed agent messages with signed event envelopes', async () => {
    const { store, project, robot, agent } = fixture();
    const secret = createSigningSecret();
    const webhook = store.createWebhook({
      projectId: project.id, name: 'Agent callback', url: 'https://example.com/webhook',
      signingSecretEncrypted: encryptSigningSecret(secret), eventTypes: ['ticket.message.agent'],
      timeoutSeconds: 5, maxRetries: 3,
    });
    const { ticket } = store.createTicket({ projectId: project.id, robotId: robot.id, title: 'Blocked', content: 'Help' });
    store.acceptTicket(ticket.id, agent.id, `ticket_${ticket.id}`);
    store.addMessage({ ticketId: ticket.id, senderId: agent.id, senderType: 'AGENT', senderName: agent.displayName, content: 'Continue now' });

    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response('accepted', { status: 200 }));
    const dispatcher = new WebhookDispatcher(store, fetchMock as typeof fetch);
    await dispatcher.dispatchDue();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    const headers = new Headers(init.headers);
    const body = String(init.body);
    expect(JSON.parse(body)).toMatchObject({ eventType: 'ticket.message.agent', ticketId: ticket.id, data: { message: { content: 'Continue now' } } });
    expect(verifyWebhookSignature(secret, headers.get('X-Webhook-Timestamp')!, body, headers.get('X-Webhook-Signature')!)).toBe(true);
    expect(store.listWebhookDeliveries(webhook.id)).toMatchObject([{ status: 'DELIVERED', attemptCount: 1, responseStatus: 200 }]);
  });

  it('marks a delivery failed when retries are disabled', async () => {
    const { store, project, robot } = fixture();
    const webhook = store.createWebhook({
      projectId: project.id, name: 'Failing callback', url: 'https://example.com/fail',
      signingSecretEncrypted: encryptSigningSecret(createSigningSecret()), eventTypes: ['ticket.created'],
      timeoutSeconds: 5, maxRetries: 0,
    });
    store.createTicket({ projectId: project.id, robotId: robot.id, title: 'Blocked', content: 'Help' });
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response('unavailable', { status: 503 }));

    await new WebhookDispatcher(store, fetchMock as typeof fetch).dispatchDue();

    expect(store.listWebhookDeliveries(webhook.id)).toMatchObject([{
      status: 'FAILED', attemptCount: 1, responseStatus: 503, lastError: 'HTTP 503',
    }]);
  });
});
