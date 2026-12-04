import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual,
} from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Store } from './db.js';
import type { WebhookDeliveryContext, WebhookEventType } from './types.js';

export const WEBHOOK_EVENT_TYPES: WebhookEventType[] = [
  'ticket.created',
  'ticket.processing',
  'ticket.message.agent',
  'ticket.message.robot',
  'ticket.closed.manual',
  'ticket.closed.timeout',
  'ticket.transferred', 'ticket.released', 'ticket.approval.completed',
];

function encryptionKey(): Buffer {
  const configured = process.env.WEBHOOK_ENCRYPTION_KEY;
  if (process.env.NODE_ENV === 'production' && !configured) {
    throw new Error('生产环境必须设置 WEBHOOK_ENCRYPTION_KEY');
  }
  const source = configured ?? 'local-development-webhook-key';
  return createHash('sha256').update(source).digest();
}

export function assertWebhookConfiguration(): void {
  encryptionKey();
}

export function createSigningSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

export function encryptSigningSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptSigningSecret(value: string): string {
  const [ivValue, tagValue, encryptedValue] = value.split('.');
  if (!ivValue || !tagValue || !encryptedValue) throw new Error('Webhook 签名密钥格式无效');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivValue, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagValue, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encryptedValue, 'base64url')), decipher.final()]).toString('utf8');
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = parts as [number, number, number, number];
  return first === 10
    || first === 127
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168);
}

function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return isPrivateIpv4(address) || address === '0.0.0.0';
  if (isIP(address) !== 6) return false;
  const normalized = address.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    const mappedIpv4 = normalized.slice('::ffff:'.length);
    return isPrivateIpv4(mappedIpv4) || mappedIpv4 === '0.0.0.0';
  }
  return normalized === '::' || normalized === '::1'
    || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:');
}

export function validateWebhookUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch { throw new Error('Webhook URL 格式无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Webhook URL 仅支持 HTTP 或 HTTPS');
  if (url.username || url.password) throw new Error('Webhook URL 不能包含账号或密码');
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') throw new Error('生产环境 Webhook 必须使用 HTTPS');
  const allowPrivate = process.env.NODE_ENV !== 'production' || process.env.WEBHOOK_ALLOW_PRIVATE_NETWORK === 'true';
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!allowPrivate && (
    hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || isPrivateAddress(hostname)
  )) throw new Error('Webhook URL 不能指向本机或私有网络');
  return url;
}

async function assertResolvedWebhookTargetSafe(url: URL): Promise<void> {
  if (process.env.NODE_ENV !== 'production' || process.env.WEBHOOK_ALLOW_PRIVATE_NETWORK === 'true') return;
  if (isIP(url.hostname.replace(/^\[|\]$/g, ''))) return;
  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(item => isPrivateAddress(item.address))) {
    throw new Error('Webhook 域名不能解析到本机或私有网络');
  }
}

export function signWebhookPayload(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function verifyWebhookSignature(secret: string, timestamp: string, body: string, signature: string): boolean {
  const expected = Buffer.from(signWebhookPayload(secret, timestamp, body));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function retryDelayMs(attemptCount: number): number {
  const delays = [30_000, 120_000, 600_000, 1_800_000, 3_600_000];
  return delays[Math.min(Math.max(attemptCount - 1, 0), delays.length - 1)]!;
}

export class WebhookDispatcher {
  constructor(private readonly store: Store, private readonly fetchImpl: typeof fetch = fetch) {}

  async dispatchDue(limit = 20): Promise<void> {
    const deliveries = this.store.claimDueWebhookDeliveries(limit);
    await Promise.all(deliveries.map(delivery => this.deliverContext(delivery)));
  }

  async deliverById(id: string) {
    const delivery = this.store.claimWebhookDelivery(id);
    if (!delivery) return this.store.getWebhookDelivery(id);
    return this.deliverContext(delivery);
  }

  private async deliverContext(delivery: WebhookDeliveryContext) {
    const event = delivery.event;
    if (delivery.webhook.robotId && !this.store.aiWebhookAllowed(delivery.webhook.robotId, event.ticketId)) {
      return this.store.completeWebhookDelivery({ id: delivery.id, status: 'FAILED', attemptCount: delivery.attemptCount,
        nextAttemptAt: new Date().toISOString(), responseStatus: null, responseBodyPreview: null, lastError: 'AI 当前没有此工单的读取权限，已停止投递' });
    }
    const body = JSON.stringify({
      eventId: event.id,
      eventType: event.eventType,
      occurredAt: event.createdAt,
      projectId: event.projectId,
      ticketId: event.ticketId,
      sequence: event.sequence,
      data: event.payload,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const secret = decryptSigningSecret(delivery.signingSecretEncrypted);
    const attemptCount = delivery.attemptCount + 1;
    try {
      const url = validateWebhookUrl(delivery.webhook.url);
      await assertResolvedWebhookTargetSafe(url);
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'User-Agent': 'Blank-Desk-Webhook/1.2.0',
          'X-Webhook-Event': event.eventType,
          'X-Webhook-Id': event.id,
          'X-Webhook-Timestamp': timestamp,
          'X-Webhook-Signature': signWebhookPayload(secret, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(delivery.webhook.timeoutSeconds * 1000),
      });
      const responseBody = (await response.text()).slice(0, 1000);
      if (response.ok) {
        return this.store.completeWebhookDelivery({
          id: delivery.id, status: 'DELIVERED', attemptCount, nextAttemptAt: new Date().toISOString(),
          responseStatus: response.status, responseBodyPreview: responseBody, lastError: null,
        });
      }
      return this.fail(delivery, attemptCount, `HTTP ${response.status}`, response.status, responseBody);
    } catch (error) {
      return this.fail(delivery, attemptCount, error instanceof Error ? error.message : String(error));
    }
  }

  private fail(delivery: WebhookDeliveryContext, attemptCount: number, message: string, responseStatus?: number, responseBodyPreview?: string) {
    const canRetry = attemptCount <= delivery.webhook.maxRetries;
    const nextAttemptAt = new Date(Date.now() + (canRetry ? retryDelayMs(attemptCount) : 0)).toISOString();
    return this.store.completeWebhookDelivery({
      id: delivery.id, status: canRetry ? 'RETRY' : 'FAILED', attemptCount, nextAttemptAt,
      responseStatus: responseStatus ?? null, responseBodyPreview: responseBodyPreview ?? null, lastError: message,
    });
  }
}
