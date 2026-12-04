export type Role = 'ADMIN' | 'ROBOT' | 'AGENT';
export interface PermissionRole {
  id: string; name: string; roleType: 'MEMBER' | 'AI'; description: string; permissions: string[];
  isDefault: boolean; accountCount: number; createdAt: string;
}
export interface AccountIdentity {
  id: string; username: string; displayName: string; description: string; roleType: 'MEMBER' | 'AI' | 'ADMIN';
  roleId: string | null; roleInfo: Pick<PermissionRole, 'id' | 'name' | 'roleType' | 'description'> | null;
}

export type TicketStatus =
  | 'WAITING'
  | 'PROCESSING'
  | 'CLOSED_MANUAL'
  | 'CLOSED_TIMEOUT';

export type SenderType = 'ROBOT' | 'AGENT' | 'SYSTEM';

export interface Project {
  id: string;
  name: string;
  idleTimeoutMinutes: number;
  waitingTimeoutMinutes: number;
  maxOpenTicketsPerAi: number;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
}

export interface ProjectAccessKey {
  id: string;
  projectId: string;
  name: string;
  keyPrefix: string;
  status: 'ACTIVE' | 'DISABLED';
  lastUsedAt: string | null;
  createdAt: string;
}

export interface Account {
  roleType?: 'MEMBER' | 'AI' | 'ADMIN'; roleId?: string | null; roleInfo?: AccountIdentity['roleInfo'];
  permissions?: string[]; capabilities?: { receiveChat: boolean; receiveApproval: boolean };
  description: string;
  avatarUrl: string | null;
  avatarColor: string;
  totpEnabled: boolean;
  id: string;
  projectId: string | null;
  username: string;
  displayName: string;
  role: Role;
  status: 'ACTIVE' | 'DISABLED';
  createdAt: string;
}

export interface Ticket {
  initiator?: AccountIdentity | null; target?: AccountIdentity | null; assignee?: AccountIdentity | null;
  decisionActor?: AccountIdentity | null;
  initiatorId: string;
  targetAccountId: string | null;
  idleTimeoutMinutes?: number;
  type: 'CHAT' | 'APPROVAL';
  options: string[];
  decision: { option: string | null; input: string; agentId: string; decidedAt: string } | null;
  transferred: boolean;
  waitingExpiresAt: string | null;
  id: string;
  projectId: string;
  robotId: string;
  assigneeId: string | null;
  title: string;
  status: TicketStatus;
  lastMessageAt: string;
  expiresAt: string | null;
  acceptedAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  createdAt: string;
}

export interface FileAttachment {
  id: string; name: string; size: number; mimeType: string; extension: string; sha256: string; downloadPath: string;
}
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type MessageMetadata = { [key: string]: JsonValue };
export interface Message {
  metadata: MessageMetadata | null;
  attachments: FileAttachment[];
  sender?: AccountIdentity | null;
  senderAvatarUrl?: string | null;
  senderAvatarColor?: string;
  id: string;
  ticketId: string;
  senderId: string;
  senderType: SenderType;
  senderName: string;
  content: string;
  createdAt: string;
}

export interface TicketView extends Ticket {
  initiatorName: string;
  initiatorRole: Role;
  targetName: string | null;
  targetRole: Role | null;
  robotAvatarUrl: string | null;
  robotAvatarColor: string;
  projectName: string;
  robotName: string;
  assigneeName: string | null;
  lastMessage: string | null;
}

export type WebhookEventType =
  | 'ticket.created'
  | 'ticket.processing'
  | 'ticket.message.agent'
  | 'ticket.message.robot'
  | 'ticket.closed.manual'
  | 'ticket.closed.timeout'
  | 'ticket.transferred'
  | 'ticket.released'
  | 'ticket.approval.completed';

export interface ProjectWebhook {
  id: string;
  projectId: string;
  name: string;
  url: string;
  eventTypes: WebhookEventType[];
  robotId: string | null;
  status: 'ACTIVE' | 'DISABLED';
  timeoutSeconds: number;
  maxRetries: number;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEvent {
  id: string;
  projectId: string;
  ticketId: string | null;
  robotId: string | null;
  eventType: WebhookEventType | 'webhook.test';
  sequence: number;
  payload: Record<string, unknown>;
  createdAt: string;
}

export type WebhookDeliveryStatus = 'PENDING' | 'DELIVERING' | 'RETRY' | 'DELIVERED' | 'FAILED';

export interface WebhookDelivery {
  id: string;
  eventId: string;
  webhookId: string;
  status: WebhookDeliveryStatus;
  attemptCount: number;
  nextAttemptAt: string;
  responseStatus: number | null;
  responseBodyPreview: string | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
  eventType?: WebhookEvent['eventType'];
  ticketId?: string | null;
  webhookName?: string;
}

export interface WebhookDeliveryContext extends WebhookDelivery {
  webhook: ProjectWebhook;
  signingSecretEncrypted: string;
  event: WebhookEvent;
}
