export type Role = 'ADMIN' | 'ROBOT' | 'AGENT';
export type TicketStatus = 'WAITING' | 'PROCESSING' | 'CLOSED_MANUAL' | 'CLOSED_TIMEOUT';

export interface Account {
  avatarUrl: string | null; avatarColor: string; totpEnabled: boolean;
  id: string; projectId: string | null; username: string; displayName: string;
  role: Role; openimUserId: string; status: string; createdAt: string;
}
export type AccountProfile = Pick<Account, 'id' | 'projectId' | 'displayName' | 'avatarUrl' | 'avatarColor'>;
export interface Project {
  waitingTimeoutMinutes: number; maxOpenTicketsPerAi: number;
  id: string; name: string; idleTimeoutMinutes: number; status: string; createdAt: string;
}
export interface ProjectAccessKey {
  id: string; projectId: string; name: string; keyPrefix: string; status: 'ACTIVE' | 'DISABLED';
  lastUsedAt: string | null; createdAt: string;
}
export interface Ticket {
  idleTimeoutMinutes?: number;
  type: 'CHAT' | 'APPROVAL'; options: string[];
  decision: { option: string | null; input: string; agentId: string; decidedAt: string } | null;
  transferred: boolean; waitingExpiresAt: string | null;
  robotAvatarUrl?: string | null; robotAvatarColor?: string;
  id: string; projectId: string; robotId: string; assigneeId: string | null; title: string;
  status: TicketStatus; openimGroupId: string | null; lastMessageAt: string; expiresAt: string | null;
  acceptedAt: string | null; closedAt: string | null; closeReason: string | null; createdAt: string;
  projectName?: string; robotName?: string; assigneeName?: string | null; lastMessage?: string | null;
}
export interface Message {
  senderAvatarUrl?: string | null; senderAvatarColor?: string;
  id: string; ticketId: string; senderId: string; senderType: 'ROBOT' | 'AGENT' | 'SYSTEM';
  senderName: string; content: string; createdAt: string;
}

export interface TicketPage {
  tickets: Ticket[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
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
  id: string; projectId: string; name: string; url: string; eventTypes: WebhookEventType[];
  robotId: string | null; status: 'ACTIVE' | 'DISABLED'; timeoutSeconds: number;
  maxRetries: number; createdAt: string; updatedAt: string; projectName?: string;
}

export type WebhookDeliveryStatus = 'PENDING' | 'DELIVERING' | 'RETRY' | 'DELIVERED' | 'FAILED';

export interface WebhookDelivery {
  id: string; eventId: string; webhookId: string; status: WebhookDeliveryStatus;
  attemptCount: number; nextAttemptAt: string; responseStatus: number | null;
  responseBodyPreview: string | null; lastError: string | null; deliveredAt: string | null;
  createdAt: string; updatedAt: string; eventType?: WebhookEventType | 'webhook.test';
  ticketId?: string | null; webhookName?: string;
}
