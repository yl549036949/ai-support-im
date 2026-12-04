import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  Account, Message, MessageMetadata, Project, ProjectAccessKey, ProjectWebhook, Role, SenderType, Ticket, TicketStatus, TicketView,
  WebhookDelivery, WebhookDeliveryContext, WebhookDeliveryStatus, WebhookEvent, WebhookEventType,
} from './types.js';
import { createToken, decryptAccountApiKey, encryptAccountApiKey, hashPassword, hashToken, verifyPassword } from './security.js';
import { generateTotpSecret, verifyTotp } from './totp.js';
import { APPROVAL_OTHER_OPTION, approvalOptions } from './approval.js';
import { RoleStore, RoleError, identity } from './roles.js';
import { canReceive, hasPermission } from './permissions.js';
import { removeRetiredColumns } from './migrations.js';
import { FileStore } from './files.js';
import { serializeMetadata } from './metadata.js';

export class BusinessError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const avatarColors = ['#175CD3', '#7F56D9', '#039855', '#DC6803', '#C11574', '#0E7090'];

type Row = Record<string, unknown>;
type TicketFilters = {
  id?: string;
  visibilityAccount?: Account;
  participantRobotId?: string;
  direction?: 'incoming' | 'outgoing';
  projectId?: string;
  assigneeId?: string;
  status?: TicketStatus | 'CLOSED';
  viewerAgentId?: string;
  keyword?: string;
};

function now(): string {
  return new Date().toISOString();
}

function mapProject(row: Row): Project {
  return {
    id: String(row.id), name: String(row.name),
    idleTimeoutMinutes: Number(row.idle_timeout_minutes), status: row.status as Project['status'],
    waitingTimeoutMinutes: Number(row.waiting_timeout_minutes ?? 0), maxOpenTicketsPerAi: Number(row.max_open_tickets_per_ai ?? 0),
    createdAt: String(row.created_at),
  };
}

function mapAccountBase(row: Row): Account {
  return {
    description: String(row.description ?? ''),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    avatarColor: String(row.avatar_color ?? '#175CD3'), totpEnabled: Boolean(row.totp_secret),
    id: String(row.id), projectId: row.project_id ? String(row.project_id) : null,
    username: String(row.username), displayName: String(row.display_name), role: row.role as Role,
    status: row.status as Account['status'],
    createdAt: String(row.created_at),
  };
}

function mapProjectAccessKey(row: Row): ProjectAccessKey {
  return {
    id: String(row.id), projectId: String(row.project_id), name: String(row.name),
    keyPrefix: String(row.key_prefix), status: row.status as ProjectAccessKey['status'],
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null, createdAt: String(row.created_at),
  };
}

function mapTicket(row: Row): Ticket {
  const type = (row.type ?? 'CHAT') as Ticket['type'];
  const options = JSON.parse(String(row.options ?? '[]')) as string[];
  return {
    initiatorId: String(row.initiator_id ?? row.robot_id), targetAccountId: row.target_account_id ? String(row.target_account_id) : null,
    type, options: type === 'APPROVAL' ? approvalOptions(options) : options,
    decision: row.decision ? JSON.parse(String(row.decision)) as Ticket['decision'] : null,
    transferred: Boolean(row.transferred), waitingExpiresAt: row.waiting_expires_at ? String(row.waiting_expires_at) : null,
    id: String(row.id), projectId: String(row.project_id), robotId: String(row.robot_id),
    assigneeId: row.assignee_id ? String(row.assignee_id) : null, title: String(row.title),
    status: row.status as TicketStatus,
    lastMessageAt: String(row.last_message_at), expiresAt: row.expires_at ? String(row.expires_at) : null,
    acceptedAt: row.accepted_at ? String(row.accepted_at) : null,
    closedAt: row.closed_at ? String(row.closed_at) : null,
    closeReason: row.close_reason ? String(row.close_reason) : null,
    createdAt: String(row.created_at),
  };
}

function mapMessage(row: Row): Message {
  return {
    metadata: row.metadata ? JSON.parse(String(row.metadata)) as MessageMetadata : null,
    attachments: [],
    sender: row.sender_identity ? JSON.parse(String(row.sender_identity)) : null,
    id: String(row.id), ticketId: String(row.ticket_id), senderId: String(row.sender_id),
    senderType: row.sender_type as SenderType, senderName: String(row.sender_name),
    content: String(row.content),
    createdAt: String(row.created_at),
  };
}

function mapWebhook(row: Row): ProjectWebhook {
  return {
    id: String(row.id), projectId: String(row.project_id), name: String(row.name), url: String(row.url),
    eventTypes: JSON.parse(String(row.event_types)) as WebhookEventType[],
    robotId: row.robot_id ? String(row.robot_id) : null,
    status: row.status as ProjectWebhook['status'], timeoutSeconds: Number(row.timeout_seconds),
    maxRetries: Number(row.max_retries), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapWebhookEvent(row: Row): WebhookEvent {
  return {
    id: String(row.id), projectId: String(row.project_id), ticketId: row.ticket_id ? String(row.ticket_id) : null,
    robotId: row.robot_id ? String(row.robot_id) : null, eventType: row.event_type as WebhookEvent['eventType'],
    sequence: Number(row.sequence), payload: JSON.parse(String(row.payload)) as Record<string, unknown>,
    createdAt: String(row.created_at),
  };
}

function mapWebhookDelivery(row: Row): WebhookDelivery {
  return {
    id: String(row.id), eventId: String(row.event_id), webhookId: String(row.webhook_id),
    status: row.status as WebhookDeliveryStatus, attemptCount: Number(row.attempt_count),
    nextAttemptAt: String(row.next_attempt_at), responseStatus: row.response_status === null || row.response_status === undefined ? null : Number(row.response_status),
    responseBodyPreview: row.response_body_preview ? String(row.response_body_preview) : null,
    lastError: row.last_error ? String(row.last_error) : null, deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    eventType: row.event_type ? row.event_type as WebhookEvent['eventType'] : undefined,
    ticketId: row.ticket_id === undefined ? undefined : row.ticket_id ? String(row.ticket_id) : null,
    webhookName: row.webhook_name ? String(row.webhook_name) : undefined,
  };
}

export class Store {
  readonly db: DatabaseSync;
  readonly roles: RoleStore;
  readonly files: FileStore;
  private mapAccount = (row: Row): Account => this.roles.enrich(mapAccountBase(row), row.role_id ? String(row.role_id) : null);

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
    this.roles = new RoleStore(this.db);
    this.files = new FileStore(this.db);
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, name TEXT NOT NULL,
        idle_timeout_minutes INTEGER NOT NULL DEFAULT 20,
        status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT,
        api_key_hash TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_access_keys (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL, key_prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'ACTIVE', last_used_at TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tickets (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
        robot_id TEXT NOT NULL REFERENCES accounts(id), assignee_id TEXT REFERENCES accounts(id),
        title TEXT NOT NULL, status TEXT NOT NULL,
        last_message_at TEXT NOT NULL, expires_at TEXT, accepted_at TEXT,
        closed_at TEXT, close_reason TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
        sender_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL,
        content TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS project_webhooks (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL, url TEXT NOT NULL, signing_secret_encrypted TEXT NOT NULL,
        event_types TEXT NOT NULL, robot_id TEXT REFERENCES accounts(id),
        status TEXT NOT NULL DEFAULT 'ACTIVE', timeout_seconds INTEGER NOT NULL DEFAULT 5,
        max_retries INTEGER NOT NULL DEFAULT 5, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS outbox_events (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        ticket_id TEXT REFERENCES tickets(id) ON DELETE CASCADE, robot_id TEXT REFERENCES accounts(id),
        event_type TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
        webhook_id TEXT NOT NULL REFERENCES project_webhooks(id) ON DELETE CASCADE,
        status TEXT NOT NULL, attempt_count INTEGER NOT NULL DEFAULT 0,
        next_attempt_at TEXT NOT NULL, response_status INTEGER, response_body_preview TEXT,
        last_error TEXT, delivered_at TEXT, locked_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(event_id, webhook_id)
      );
      CREATE INDEX IF NOT EXISTS idx_tickets_project_status ON tickets(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_tickets_assignee_status ON tickets(assignee_id, status);
      CREATE INDEX IF NOT EXISTS idx_messages_ticket_time ON messages(ticket_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_webhooks_project_status ON project_webhooks(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_project_access_keys_project ON project_access_keys(project_id, status);
      CREATE INDEX IF NOT EXISTS idx_outbox_ticket_sequence ON outbox_events(ticket_id, sequence);
      CREATE INDEX IF NOT EXISTS idx_deliveries_due ON webhook_deliveries(status, next_attempt_at);
    `);
    const accountColumns = this.db.prepare('PRAGMA table_info(accounts)').all() as Row[];
    if (!accountColumns.some(column => String(column.name) === 'api_key_encrypted')) {
      this.db.exec('ALTER TABLE accounts ADD COLUMN api_key_encrypted TEXT');
    }
    const addColumns = (table: string, columns: Record<string, string>) => {
      const existing = this.db.prepare(`PRAGMA table_info(${table})`).all() as Row[];
      for (const [name, type] of Object.entries(columns)) {
        if (!existing.some(column => column.name === name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
      }
    };
    addColumns('projects', { waiting_timeout_minutes: 'INTEGER NOT NULL DEFAULT 0', max_open_tickets_per_ai: 'INTEGER NOT NULL DEFAULT 0' });
    addColumns('accounts', { description: "TEXT NOT NULL DEFAULT ''", avatar_url: 'TEXT', avatar_color: "TEXT NOT NULL DEFAULT '#175CD3'", totp_secret: 'TEXT', totp_pending: 'TEXT', totp_pending_expires: 'TEXT', totp_last_step: 'INTEGER NOT NULL DEFAULT -1' });
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_accounts_directory ON accounts(project_id, status, role, created_at, id)');
    if (!accountColumns.some(column => column.name === 'avatar_color')) {
      for (const row of this.db.prepare('SELECT id FROM accounts').all() as Row[]) {
        this.db.prepare('UPDATE accounts SET avatar_color = ? WHERE id = ?').run(avatarColors[Math.floor(Math.random() * avatarColors.length)]!, String(row.id));
      }
    }
    addColumns('tickets', { type: "TEXT NOT NULL DEFAULT 'CHAT'", options: "TEXT NOT NULL DEFAULT '[]'", decision: 'TEXT', transferred: 'INTEGER NOT NULL DEFAULT 0', waiting_expires_at: 'TEXT' });
    addColumns('tickets', { initiator_id: 'TEXT REFERENCES accounts(id)', target_account_id: 'TEXT REFERENCES accounts(id)' });
    addColumns('messages', { metadata: 'TEXT' });
    this.db.exec('UPDATE tickets SET initiator_id = robot_id WHERE initiator_id IS NULL');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tickets_initiator_status ON tickets(initiator_id, status); CREATE INDEX IF NOT EXISTS idx_tickets_target_status ON tickets(target_account_id, status)');
    // Older versions cleared the transfer marker on acceptance. Restore it for
    // the current targeted assignment when the last routing event was a transfer.
    this.db.exec(`UPDATE tickets SET transferred = 1 WHERE transferred = 0 AND target_account_id IS NOT NULL
      AND (SELECT event_type FROM outbox_events e WHERE e.ticket_id = tickets.id
        AND e.event_type IN ('ticket.transferred', 'ticket.released') ORDER BY e.sequence DESC LIMIT 1) = 'ticket.transferred'`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS login_challenges (
      token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
    )`);
    removeRetiredColumns(this.db);
  }

  initializeAdministrator(input: { username?: string; password?: string }): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare("SELECT id FROM accounts WHERE role = 'ADMIN' LIMIT 1").get();
      if (existing) {
        this.db.exec('COMMIT');
        return false;
      }
      const username = input.username?.trim();
      const password = input.password;
      if (!username || !password) throw new Error('首次启动请在 .env 中设置 INITIAL_ADMIN_USERNAME 和 INITIAL_ADMIN_PASSWORD');
      if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new Error('INITIAL_ADMIN_USERNAME 必须为 3–40 位字母、数字、点、下划线或短横线');
      if (password.length < 6 || password.length > 100 || !password.trim()) throw new Error('INITIAL_ADMIN_PASSWORD 必须为 6–100 位且不能全为空白字符');
      if (this.db.prepare('SELECT id FROM accounts WHERE username = ?').get(username)) {
        throw new Error('INITIAL_ADMIN_USERNAME 已被现有账号使用，请指定其他管理员账号');
      }
      const id = randomUUID();
      this.db.prepare(`
        INSERT INTO accounts (id, project_id, username, display_name, role, password_hash, status, created_at, avatar_color)
        VALUES (?, NULL, ?, '系统管理员', 'ADMIN', ?, 'ACTIVE', ?, ?)
      `).run(id, username, hashPassword(password), now(), avatarColors[Math.floor(Math.random() * avatarColors.length)]!);
      this.db.exec('COMMIT');
      return true;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  login(username: string, password: string): { token: string; account: Account } | { requiresTotp: true; challengeToken: string } | null {
    const row = this.db.prepare(`SELECT * FROM accounts WHERE username = ? AND status = 'ACTIVE'`).get(username) as Row | undefined;
    if (!row || !row.password_hash || !verifyPassword(password, String(row.password_hash))) return null;
    if (row.totp_secret) {
      this.db.prepare('DELETE FROM login_challenges WHERE expires_at <= ?').run(now());
      const token = createToken('challenge');
      this.db.prepare('INSERT INTO login_challenges (token_hash, account_id, expires_at) VALUES (?, ?, ?)')
        .run(hashToken(token), String(row.id), new Date(Date.now() + 300000).toISOString());
      return { requiresTotp: true, challengeToken: token };
    }
    return this.createSession(String(row.id));
  }

  createSession(accountId: string): { token: string; account: Account } {
    const token = createToken('session');
    const expiresAt = new Date(Date.now() + 7 * 86400_000).toISOString();
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hashToken(token), accountId, expiresAt);
    return { token, account: this.getAccount(accountId)! };
  }

  accountBySession(token: string): Account | null {
    const row = this.db.prepare(`
      SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND a.status = 'ACTIVE'
    `).get(hashToken(token), now()) as Row | undefined;
    return row ? this.mapAccount(row) : null;
  }

  verifyPasswordForAccount(id: string, password: string): boolean {
    const row = this.db.prepare("SELECT password_hash FROM accounts WHERE id = ? AND status = 'ACTIVE'").get(id) as Row | undefined;
    return Boolean(row?.password_hash && verifyPassword(password, String(row.password_hash)));
  }

  verifyAccountTotp(id: string, code: string): boolean {
    const row = this.db.prepare('SELECT totp_secret, totp_last_step FROM accounts WHERE id = ?').get(id) as Row | undefined;
    if (!row?.totp_secret) return false;
    const step = verifyTotp(decryptAccountApiKey(String(row.totp_secret)), code, Number(row.totp_last_step));
    if (step === null) return false;
    this.db.prepare('UPDATE accounts SET totp_last_step = ? WHERE id = ?').run(step, id);
    return true;
  }

  completeTotpLogin(challenge: string, code: string): { token: string; account: Account } | null {
    const hashed = hashToken(challenge);
    const row = this.db.prepare('SELECT * FROM login_challenges WHERE token_hash = ? AND expires_at > ? AND attempts < 5').get(hashed, now()) as Row | undefined;
    if (!row || this.getAccount(String(row.account_id))?.status !== 'ACTIVE') return null;
    this.db.prepare('UPDATE login_challenges SET attempts = attempts + 1 WHERE token_hash = ?').run(hashed);
    if (!this.verifyAccountTotp(String(row.account_id), code)) return null;
    this.db.prepare('DELETE FROM login_challenges WHERE token_hash = ?').run(hashed);
    return this.createSession(String(row.account_id));
  }

  prepareTotp(id: string): string {
    const secret = generateTotpSecret();
    this.db.prepare('UPDATE accounts SET totp_pending = ?, totp_pending_expires = ? WHERE id = ?')
      .run(encryptAccountApiKey(secret), new Date(Date.now() + 600000).toISOString(), id);
    return secret;
  }

  bindTotp(id: string, code: string): boolean {
    const row = this.db.prepare('SELECT totp_pending FROM accounts WHERE id = ? AND totp_pending_expires > ? AND totp_secret IS NULL').get(id, now()) as Row | undefined;
    if (!row?.totp_pending) return false;
    const step = verifyTotp(decryptAccountApiKey(String(row.totp_pending)), code);
    if (step === null) return false;
    this.db.prepare('UPDATE accounts SET totp_secret = totp_pending, totp_pending = NULL, totp_pending_expires = NULL, totp_last_step = ? WHERE id = ?').run(step, id);
    this.revokeSessions(id);
    return true;
  }

  revokeSessions(id: string): void {
    this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
    this.db.prepare('DELETE FROM login_challenges WHERE account_id = ?').run(id);
  }

  updateProfile(id: string, input: { displayName?: string; description?: string; password?: string; avatarUrl?: string | null }): Account {
    const current = this.getAccount(id)!;
    this.db.prepare('UPDATE accounts SET display_name = ?, password_hash = COALESCE(?, password_hash), avatar_url = ? WHERE id = ?')
      .run(input.displayName ?? current.displayName, input.password ? hashPassword(input.password) : null,
        input.avatarUrl === undefined ? current.avatarUrl : input.avatarUrl, id);
    if (input.description !== undefined) this.db.prepare('UPDATE accounts SET description = ? WHERE id = ?').run(input.description, id);
    if (input.password) this.revokeSessions(id);
    return this.getAccount(id)!;
  }

  robotByApiKey(key: string): Account | null {
    const row = this.db.prepare(`SELECT * FROM accounts WHERE api_key_hash = ? AND role = 'ROBOT' AND status = 'ACTIVE'`)
      .get(hashToken(key)) as Row | undefined;
    return row ? this.mapAccount(row) : null;
  }

  listProjects(): Project[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all() as Row[]).map(mapProject);
  }

  getProject(id: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined;
    return row ? mapProject(row) : null;
  }

  createProject(input: { name: string; idleTimeoutMinutes: number; waitingTimeoutMinutes?: number; maxOpenTicketsPerAi?: number }): Project {
    const project: Project = { id: randomUUID(), waitingTimeoutMinutes: 0, maxOpenTicketsPerAi: 0, ...input, status: 'ACTIVE', createdAt: now() };
    this.db.prepare('INSERT INTO projects (id, name, idle_timeout_minutes, status, created_at, waiting_timeout_minutes, max_open_tickets_per_ai) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      project.id, project.name, project.idleTimeoutMinutes, project.status, project.createdAt,
      project.waitingTimeoutMinutes, project.maxOpenTicketsPerAi,
    );
    return project;
  }

  updateProject(id: string, input: Partial<Pick<Project, 'name' | 'idleTimeoutMinutes' | 'waitingTimeoutMinutes' | 'maxOpenTicketsPerAi' | 'status'>>): Project | null {
    const current = this.getProject(id);
    if (!current) return null;
    this.db.prepare('UPDATE projects SET name = ?, idle_timeout_minutes = ?, status = ?, waiting_timeout_minutes = ?, max_open_tickets_per_ai = ? WHERE id = ?').run(
      input.name ?? current.name, input.idleTimeoutMinutes ?? current.idleTimeoutMinutes, input.status ?? current.status,
      input.waitingTimeoutMinutes ?? current.waitingTimeoutMinutes, input.maxOpenTicketsPerAi ?? current.maxOpenTicketsPerAi, id,
    );
    return this.getProject(id);
  }

  deleteProject(id: string): 'DELETED' | 'NOT_FOUND' | 'HAS_ACCOUNTS' {
    if (!this.getProject(id)) return 'NOT_FOUND';
    const accountCount = Number((this.db.prepare(`
      SELECT COUNT(*) count FROM accounts WHERE project_id = ? AND status <> 'DELETED'
    `).get(id) as Row).count);
    if (accountCount > 0) return 'HAS_ACCOUNTS';

    this.db.exec('BEGIN');
    try {
      this.db.prepare(`
        DELETE FROM webhook_deliveries
        WHERE event_id IN (SELECT id FROM outbox_events WHERE project_id = ?)
           OR webhook_id IN (SELECT id FROM project_webhooks WHERE project_id = ?)
      `).run(id, id);
      this.db.prepare('DELETE FROM outbox_events WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM project_webhooks WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM project_access_keys WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM messages WHERE ticket_id IN (SELECT id FROM tickets WHERE project_id = ?)').run(id);
      this.db.prepare('DELETE FROM tickets WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE account_id IN (SELECT id FROM accounts WHERE project_id = ?)').run(id);
      this.db.prepare('DELETE FROM accounts WHERE project_id = ?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
      this.db.exec('COMMIT');
      return 'DELETED';
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  createProjectAccessKey(projectId: string, name: string): { accessKey: ProjectAccessKey; apiKey: string } {
    const id = randomUUID();
    const apiKey = createToken('project');
    const createdAt = now();
    this.db.prepare(`
      INSERT INTO project_access_keys (id, project_id, name, key_prefix, key_hash, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?)
    `).run(id, projectId, name, apiKey.slice(0, 16), hashToken(apiKey), createdAt);
    const row = this.db.prepare('SELECT * FROM project_access_keys WHERE id = ?').get(id) as Row;
    return { accessKey: mapProjectAccessKey(row), apiKey };
  }

  listProjectAccessKeys(projectId: string): ProjectAccessKey[] {
    return (this.db.prepare('SELECT * FROM project_access_keys WHERE project_id = ? ORDER BY created_at DESC').all(projectId) as Row[])
      .map(mapProjectAccessKey);
  }

  updateProjectAccessKey(id: string, projectId: string, status: ProjectAccessKey['status']): ProjectAccessKey | null {
    const result = this.db.prepare('UPDATE project_access_keys SET status = ? WHERE id = ? AND project_id = ?').run(status, id, projectId);
    if (result.changes !== 1) return null;
    return mapProjectAccessKey(this.db.prepare('SELECT * FROM project_access_keys WHERE id = ?').get(id) as Row);
  }

  deleteProjectAccessKey(id: string, projectId: string): boolean {
    return this.db.prepare('DELETE FROM project_access_keys WHERE id = ? AND project_id = ?').run(id, projectId).changes === 1;
  }

  projectByAccessKey(apiKey: string): Project | null {
    const row = this.db.prepare(`
      SELECT p.*, k.id access_key_id FROM project_access_keys k
      JOIN projects p ON p.id = k.project_id
      WHERE k.key_hash = ? AND k.status = 'ACTIVE' AND p.status = 'ACTIVE'
    `).get(hashToken(apiKey)) as Row | undefined;
    if (!row) return null;
    this.db.prepare('UPDATE project_access_keys SET last_used_at = ? WHERE id = ?').run(now(), String(row.access_key_id));
    return mapProject(row);
  }

  listAccounts(projectId: string): Account[] {
    return (this.db.prepare(`
      SELECT * FROM accounts WHERE project_id = ? AND status <> 'DELETED' ORDER BY role, created_at
    `).all(projectId) as Row[]).map(this.mapAccount);
  }

  listAccountDirectoryPage(input: { projectId: string; role?: 'ROBOT' | 'AGENT'; roleId?: string; allowedRoles?: Array<'ROBOT' | 'AGENT'>; ticketType?: Ticket['type']; excludeIds: string[]; keyword: string; page: number; pageSize: number }) {
    const clauses = ["project_id = ?", "status = 'ACTIVE'", "role IN ('ROBOT', 'AGENT')"];
    const args: string[] = [input.projectId];
    if (input.role) { clauses.push('role = ?'); args.push(input.role); }
    if (input.roleId) { clauses.push('role_id = ?'); args.push(input.roleId); }
    if (input.allowedRoles) { clauses.push(`role IN (${input.allowedRoles.length ? input.allowedRoles.map(() => '?').join(',') : "''"})`); args.push(...input.allowedRoles); }
    const memberReceive = input.ticketType === 'CHAT' ? ['chat.accept'] : input.ticketType === 'APPROVAL' ? ['approval.accept'] : ['chat.accept', 'approval.accept'];
    const aiReceive = input.ticketType === 'CHAT' ? ['chat.receive'] : input.ticketType === 'APPROVAL' ? ['approval.receive'] : ['chat.receive', 'approval.receive'];
    const has = (keys: string[]) => `EXISTS (SELECT 1 FROM permission_roles pr, json_each(pr.permissions) permission WHERE pr.id = accounts.role_id AND permission.value IN (${keys.map(() => '?').join(',')}))`;
    clauses.push(`((role = 'AGENT' AND ${has(memberReceive)} AND ${has(['ticket.read'])}) OR (role = 'ROBOT' AND ${has(aiReceive)} AND ${has(['ai.read'])}))`);
    args.push(...memberReceive, 'ticket.read', ...aiReceive, 'ai.read');
    if (input.excludeIds.length) { clauses.push(`id NOT IN (${input.excludeIds.map(() => '?').join(', ')})`); args.push(...input.excludeIds); }
    const keyword = input.keyword.trim().toLowerCase();
    if (keyword) {
      clauses.push('(INSTR(LOWER(username), ?) > 0 OR INSTR(LOWER(display_name), ?) > 0 OR INSTR(LOWER(description), ?) > 0)');
      args.push(keyword, keyword, keyword);
    }
    const where = clauses.join(' AND ');
    const total = Number((this.db.prepare(`SELECT COUNT(*) count FROM accounts WHERE ${where}`).get(...args) as Row).count);
    const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
    const page = Math.min(input.page, totalPages);
    const rows = this.db.prepare(`SELECT id, username, display_name, description, role, avatar_url, avatar_color, role_id, status
      FROM accounts WHERE ${where} ORDER BY role, created_at, id LIMIT ? OFFSET ?`)
      .all(...args, input.pageSize, (page - 1) * input.pageSize) as Row[];
    const accounts = rows.map(row => {
      const account = this.mapAccount(row);
      const { id, username, displayName, description, role, avatarUrl, avatarColor, roleType, roleId, roleInfo, capabilities } = account;
      return { id, username, displayName, description, role, avatarUrl, avatarColor, roleType, roleId, roleInfo, capabilities };
    });
    return { accounts, pagination: { page, pageSize: input.pageSize, total, totalPages } };
  }

  getAccount(id: string): Account | null {
    const row = this.db.prepare(`SELECT * FROM accounts WHERE id = ? AND status <> 'DELETED'`).get(id) as Row | undefined;
    return row ? this.mapAccount(row) : null;
  }

  createAccount(input: { projectId: string; username: string; displayName: string; description?: string; role: 'ROBOT' | 'AGENT'; roleId?: string; password?: string; avatarUrl?: string | null }): { account: Account; apiKey?: string } {
    const permissionRole = this.roles.resolve(input.role === 'ROBOT' ? 'AI' : 'MEMBER', input.roleId);
    const id = randomUUID();
    const apiKey = input.role === 'ROBOT' ? createToken('ai') : undefined;
    const createdAt = now();
    this.db.prepare(`
      INSERT INTO accounts (id, project_id, username, display_name, role, password_hash, api_key_hash, api_key_encrypted, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
    `).run(
      id, input.projectId, input.username, input.displayName, input.role,
      input.role === 'AGENT' ? hashPassword(input.password ?? '') : null,
      apiKey ? hashToken(apiKey) : null, apiKey ? encryptAccountApiKey(apiKey) : null,
      createdAt,
    );
    this.db.prepare('UPDATE accounts SET avatar_url = ?, avatar_color = ?, description = ? WHERE id = ?')
      .run(input.avatarUrl ?? null, avatarColors[Math.floor(Math.random() * avatarColors.length)]!, input.description ?? '', id);
    this.db.prepare('UPDATE accounts SET role_id = ? WHERE id = ?').run(permissionRole.id, id);
    return { account: this.getAccount(id)!, apiKey };
  }

  updateAccount(id: string, projectId: string, input: { displayName?: string; description?: string; status?: Account['status']; password?: string; avatarUrl?: string | null; roleId?: string }): Account | null {
    const current = this.getAccount(id);
    if (!current || current.projectId !== projectId || current.role === 'ADMIN') return null;
    const permissionRole = input.roleId ? this.roles.resolve(current.role === 'ROBOT' ? 'AI' : 'MEMBER', input.roleId) : null;
    const passwordHash = input.password && current.role === 'AGENT' ? hashPassword(input.password) : null;
    this.db.prepare(`
      UPDATE accounts SET display_name = ?, status = ?, password_hash = COALESCE(?, password_hash)
      WHERE id = ? AND project_id = ?
    `).run(input.displayName ?? current.displayName, input.status ?? current.status, passwordHash, id, projectId);
    if (input.avatarUrl !== undefined) this.db.prepare('UPDATE accounts SET avatar_url = ? WHERE id = ?').run(input.avatarUrl, id);
    if (input.description !== undefined) this.db.prepare('UPDATE accounts SET description = ? WHERE id = ?').run(input.description, id);
    if (permissionRole) this.db.prepare('UPDATE accounts SET role_id = ? WHERE id = ?').run(permissionRole.id, id);
    return this.getAccount(id);
  }

  deleteAccount(id: string, projectId: string): boolean {
    const current = this.getAccount(id);
    if (!current || current.projectId !== projectId || current.role === 'ADMIN') return false;
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM sessions WHERE account_id = ?').run(id);
      const result = this.db.prepare(`
        UPDATE accounts SET username = ?, status = 'DELETED', password_hash = NULL, totp_secret = NULL, totp_pending = NULL,
          api_key_hash = NULL, api_key_encrypted = NULL
        WHERE id = ? AND project_id = ? AND status <> 'DELETED'
      `).run(`deleted-${id}`, id, projectId);
      this.db.exec('COMMIT');
      return result.changes === 1;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getRobotApiKey(id: string, projectId: string): string | null {
    const row = this.db.prepare(`SELECT api_key_encrypted FROM accounts WHERE id = ? AND project_id = ? AND role = 'ROBOT'`).get(id, projectId) as Row | undefined;
    return row?.api_key_encrypted ? decryptAccountApiKey(String(row.api_key_encrypted)) : null;
  }

  resetRobotApiKey(id: string, projectId: string): string | null {
    const account = this.getAccount(id);
    if (!account || account.projectId !== projectId || account.role !== 'ROBOT') return null;
    const apiKey = createToken('ai');
    this.db.prepare('UPDATE accounts SET api_key_hash = ?, api_key_encrypted = ? WHERE id = ? AND project_id = ?')
      .run(hashToken(apiKey), encryptAccountApiKey(apiKey), id, projectId);
    return apiKey;
  }

  getAccountByUsername(username: string): Account | null {
    const row = this.db.prepare(`SELECT * FROM accounts WHERE username = ? AND status <> 'DELETED'`).get(username) as Row | undefined;
    return row ? this.mapAccount(row) : null;
  }

  listProjectRobots(projectId: string): Account[] {
    return (this.db.prepare(`
      SELECT * FROM accounts WHERE project_id = ? AND role = 'ROBOT' AND status <> 'DELETED' ORDER BY created_at DESC
    `).all(projectId) as Row[])
      .map(this.mapAccount);
  }

  updateProjectRobot(id: string, projectId: string, input: { displayName?: string; description?: string; status?: Account['status'] }): Account | null {
    const current = this.getAccount(id);
    if (!current || current.role !== 'ROBOT') return null;
    return this.updateAccount(id, projectId, input);
  }

  createTicket(input: { projectId: string; robotId: string; initiatorId?: string; targetAccountId?: string; title: string; content: string; metadata?: MessageMetadata | null; type?: Ticket['type']; options?: string[]; attachmentIds?: string[]; idempotencyKey?: string }): { ticket: Ticket; message: Message } {
    const actorId = input.initiatorId ?? input.robotId, scope = `ticket.create:${input.projectId}`;
    const createdAt = now();
    const ticketId = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const project = this.getProject(input.projectId);
      if (!project || project.status !== 'ACTIVE') throw new BusinessError('PROJECT_DISABLED', '项目不存在或已停用');
      const initiator = this.getAccount(input.initiatorId ?? input.robotId);
      if (!initiator || initiator.status !== 'ACTIVE' || (initiator.role !== 'ADMIN' && initiator.projectId !== project.id)) throw new BusinessError('INVALID_INITIATOR', '发起账号不可用或不属于该项目');
      const target = input.targetAccountId ? this.getAccount(input.targetAccountId) : null;
      if (input.targetAccountId && (!target || target.projectId !== project.id || target.status !== 'ACTIVE' || target.role === 'ADMIN' || target.id === initiator.id)) throw new BusinessError('INVALID_TARGET_ACCOUNT', '请选择同项目其他正常的 AI 或企业成员账号');
      if (initiator.role !== 'ROBOT' && (!target || target.role !== 'ROBOT' || (input.type ?? 'CHAT') !== 'CHAT')) throw new BusinessError('HUMAN_TICKET_CHAT_ONLY', '人工仅可向指定 AI 发起对话工单');
      const robotId = initiator.role === 'ROBOT' ? initiator.id : target!.id;
      const permission = initiator.role === 'ROBOT' ? `${input.type === 'APPROVAL' ? 'approval' : 'chat'}.create.${!target ? 'public' : target.role === 'ROBOT' ? 'ai' : 'member'}` : 'ticket.create';
      if (!hasPermission(initiator, permission)) throw new RoleError('PERMISSION_DENIED', '当前角色无权发起该工单', 403);
      const replay = this.files.replay<{ ticket: Ticket; message: Message }>(actorId, scope, input.idempotencyKey, input);
      if (replay) { this.db.exec('COMMIT'); return replay; }
      if (target && !canReceive(target, input.type ?? 'CHAT')) throw new RoleError('TARGET_PERMISSION_DENIED', '接收账号未开启该类型工单的处理权限', 409);
      if (initiator.role === 'ROBOT') {
        const count = Number((this.db.prepare("SELECT COUNT(*) count FROM tickets WHERE COALESCE(initiator_id, robot_id) = ? AND status IN ('WAITING', 'PROCESSING')").get(initiator.id) as Row).count);
        if (project.maxOpenTicketsPerAi > 0 && count >= project.maxOpenTicketsPerAi) throw new BusinessError('AI_TICKET_LIMIT', '当前 AI 未结束工单数量已达到项目上限');
      }
      const automatic = target?.role === 'ROBOT';
      this.db.prepare(`
        INSERT INTO tickets (id, project_id, robot_id, initiator_id, target_account_id, assignee_id, title, status,
          last_message_at, created_at, type, options, waiting_expires_at, accepted_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(ticketId, project.id, robotId, initiator.id, target?.id ?? null, target?.id ?? null, input.title,
        automatic ? 'PROCESSING' : 'WAITING', createdAt, createdAt, input.type ?? 'CHAT',
        JSON.stringify(input.type === 'APPROVAL' ? approvalOptions(input.options ?? []) : []),
        !automatic && project.waitingTimeoutMinutes ? new Date(Date.now() + project.waitingTimeoutMinutes * 60000).toISOString() : null,
        automatic ? createdAt : null, automatic ? new Date(Date.now() + project.idleTimeoutMinutes * 60000).toISOString() : null);
      const message = this.insertMessage({ ticketId, senderId: initiator.id, senderType: initiator.role === 'ROBOT' ? 'ROBOT' : 'AGENT', senderName: initiator.displayName, content: input.content, metadata: input.metadata, attachmentIds: input.attachmentIds }, false);
      const ticket = this.getTicket(ticketId)!;
      this.enqueueWebhookEvent({ projectId: project.id, ticketId, robotId, eventType: 'ticket.created', data: { ticket, message } });
      if (automatic) this.enqueueWebhookEvent({ projectId: project.id, ticketId, robotId, eventType: 'ticket.processing', data: { ticket, agent: { id: target.id, displayName: target.displayName, role: target.role } } });
      this.files.remember(actorId, scope, input.idempotencyKey, input, { ticket, message });
      this.db.exec('COMMIT');
      return { ticket, message };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  getTicket(id: string): Ticket | null {
    const row = this.db.prepare('SELECT t.*, p.idle_timeout_minutes FROM tickets t JOIN projects p ON p.id = t.project_id WHERE t.id = ?').get(id) as Row | undefined;
    return row ? { ...this.ticketIdentities(mapTicket(row)), decisionActor: row.decision_identity ? JSON.parse(String(row.decision_identity)) : null, idleTimeoutMinutes: Number(row.idle_timeout_minutes) } : null;
  }

  private ticketIdentities(ticket: Ticket): Ticket {
    return { ...ticket, initiator: identity(this.getAccount(ticket.initiatorId)), target: ticket.targetAccountId ? identity(this.getAccount(ticket.targetAccountId)) : null,
      assignee: ticket.assigneeId ? identity(this.getAccount(ticket.assigneeId)) : null };
  }

  private ticketQuery(filters: TicketFilters): { sql: string; args: string[] } {
    const where: string[] = [];
    const args: string[] = [];
    if (filters.id) { where.push('t.id = ?'); args.push(filters.id); }
    const viewer = filters.visibilityAccount;
    if (viewer && viewer.role !== 'ADMIN') {
      const visible: string[] = [];
      if (hasPermission(viewer, 'ticket.read')) { visible.push('(t.initiator_id = ? OR t.assignee_id = ?)'); args.push(viewer.id, viewer.id); }
      if (hasPermission(viewer, 'public.read')) visible.push("(t.status = 'WAITING' AND t.assignee_id IS NULL AND t.target_account_id IS NULL)");
      where.push(visible.length ? `(${visible.join(' OR ')})` : '0 = 1');
      if (!hasPermission(viewer, 'history.read')) where.push("t.status NOT LIKE 'CLOSED_%'");
    }
    if (filters.projectId) { where.push('t.project_id = ?'); args.push(filters.projectId); }
    if (filters.assigneeId) { where.push('t.assignee_id = ?'); args.push(filters.assigneeId); }
    if (filters.status === 'CLOSED') where.push("t.status LIKE 'CLOSED_%'");
    else if (filters.status) { where.push('t.status = ?'); args.push(filters.status); }
    if (filters.viewerAgentId) {
      where.push("(t.initiator_id = ? OR (t.status = 'WAITING' AND (t.assignee_id IS NULL OR t.assignee_id = ?)) OR (t.status <> 'WAITING' AND t.assignee_id = ?))");
      args.push(filters.viewerAgentId, filters.viewerAgentId, filters.viewerAgentId);
    }
    if (filters.participantRobotId) {
      const id = filters.participantRobotId;
      if (filters.direction === 'incoming') { where.push('t.target_account_id = ?'); args.push(id); }
      else if (filters.direction === 'outgoing') { where.push('t.initiator_id = ?'); args.push(id); }
      else { where.push('(t.initiator_id = ? OR t.target_account_id = ?)'); args.push(id, id); }
    }
    const keyword = filters.keyword?.trim().toLowerCase();
    if (keyword) {
      const idKeyword = keyword.replace(/^#+\s*/, '');
      where.push(`(INSTR(LOWER(t.title), ?) > 0 OR (? <> '' AND INSTR(LOWER(t.id), ?) > 0)
        OR INSTR(LOWER(r.display_name), ?) > 0 OR INSTR(LOWER(p.name), ?) > 0
        OR INSTR(LOWER(i.display_name), ?) > 0 OR INSTR(LOWER(target.display_name), ?) > 0
        OR INSTR(LOWER((SELECT COALESCE(NULLIF(content, ''), '[文件] ' || (SELECT GROUP_CONCAT(name, '、') FROM files f WHERE f.message_id = m.id), '') FROM messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1)), ?) > 0)`);
      args.push(keyword, idKeyword, idKeyword, keyword, keyword, keyword, keyword, keyword);
    }
    const sql = `
      SELECT t.*, p.name project_name, p.idle_timeout_minutes, r.display_name robot_name, a.display_name assignee_name, r.avatar_url robot_avatar_url, r.avatar_color robot_avatar_color,
        i.display_name initiator_name, i.role initiator_role, target.display_name target_name, target.role target_role,
        (SELECT COALESCE(NULLIF(content, ''), '[文件] ' || (SELECT GROUP_CONCAT(name, '、') FROM files f WHERE f.message_id = m.id), '') FROM messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) last_message
      FROM tickets t JOIN projects p ON p.id = t.project_id JOIN accounts r ON r.id = t.robot_id
      LEFT JOIN accounts a ON a.id = t.assignee_id
      LEFT JOIN accounts i ON i.id = t.initiator_id
      LEFT JOIN accounts target ON target.id = t.target_account_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    `;
    return { sql, args };
  }

  private mapTicketViews(rows: Row[]): TicketView[] {
    return rows.map(row => ({
      ...this.ticketIdentities(mapTicket(row)), decisionActor: row.decision_identity ? JSON.parse(String(row.decision_identity)) : null, idleTimeoutMinutes: Number(row.idle_timeout_minutes), projectName: String(row.project_name), robotName: String(row.robot_name),
      initiatorName: String(row.initiator_name ?? row.robot_name), initiatorRole: (row.initiator_role ?? 'ROBOT') as Role,
      targetName: row.target_name ? String(row.target_name) : null, targetRole: row.target_role ? row.target_role as Role : null,
      robotAvatarUrl: row.robot_avatar_url ? String(row.robot_avatar_url) : null, robotAvatarColor: String(row.robot_avatar_color),
      assigneeName: row.assignee_name ? String(row.assignee_name) : null,
      lastMessage: row.last_message ? String(row.last_message) : null,
    }));
  }

  listTickets(filters: TicketFilters): TicketView[] {
    const { sql, args } = this.ticketQuery(filters);
    return this.mapTicketViews(this.db.prepare(`${sql} ORDER BY CASE t.status WHEN 'WAITING' THEN 0 WHEN 'PROCESSING' THEN 1 ELSE 2 END, t.created_at DESC, t.id DESC`).all(...args) as Row[]);
  }

  getTicketView(id: string): TicketView | null {
    const { sql, args } = this.ticketQuery({ id });
    const row = this.db.prepare(sql).get(...args) as Row | undefined;
    return row ? this.mapTicketViews([row])[0]! : null;
  }

  listAgentTicketPage(input: { projectId?: string; agentId: string; scope: 'all' | 'waiting' | 'processing' | 'closed'; status?: 'CLOSED_MANUAL' | 'CLOSED_TIMEOUT'; keyword: string; page: number; pageSize: number }) {
    const filters: TicketFilters = { projectId: input.projectId, viewerAgentId: input.agentId, keyword: input.keyword, visibilityAccount: this.getAccount(input.agentId) ?? undefined };
    if (input.scope === 'waiting') filters.status = 'WAITING';
    else if (input.scope === 'processing') filters.status = 'PROCESSING';
    else if (input.scope === 'closed') filters.status = input.status ?? 'CLOSED';
    const { sql, args } = this.ticketQuery(filters);
    const total = Number((this.db.prepare(`SELECT COUNT(*) count FROM (${sql})`).get(...args) as Row).count);
    const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
    const page = Math.min(input.page, totalPages);
    const rows = this.db.prepare(`${sql} ORDER BY CASE t.status WHEN 'WAITING' THEN 0 WHEN 'PROCESSING' THEN 1 ELSE 2 END,
      t.last_message_at DESC, t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`).all(...args, input.pageSize, (page - 1) * input.pageSize) as Row[];
    return { tickets: this.mapTicketViews(rows), pagination: { page, pageSize: input.pageSize, total, totalPages } };
  }

  listAiTicketPage(input: { projectId: string; robotId: string; direction?: 'incoming' | 'outgoing'; status?: TicketStatus | 'CLOSED'; keyword: string; page: number; pageSize: number }) {
    const { sql, args } = this.ticketQuery({ projectId: input.projectId, participantRobotId: input.robotId, direction: input.direction, status: input.status, keyword: input.keyword });
    const total = Number((this.db.prepare(`SELECT COUNT(*) count FROM (${sql})`).get(...args) as Row).count);
    const totalPages = Math.max(1, Math.ceil(total / input.pageSize));
    const page = Math.min(input.page, totalPages);
    const rows = this.db.prepare(`${sql} ORDER BY t.last_message_at DESC, t.created_at DESC, t.id DESC LIMIT ? OFFSET ?`)
      .all(...args, input.pageSize, (page - 1) * input.pageSize) as Row[];
    return { tickets: this.mapTicketViews(rows), pagination: { page, pageSize: input.pageSize, total, totalPages } };
  }

  acceptTicket(ticketId: string, agentId: string): Ticket | null {
    const project = this.db.prepare(`SELECT p.* FROM tickets t JOIN projects p ON p.id = t.project_id WHERE t.id = ?`).get(ticketId) as Row | undefined;
    if (!project) return null;
    const acceptedAt = now();
    const expiresAt = new Date(Date.now() + Number(project.idle_timeout_minutes) * 60_000).toISOString();
    const result = this.db.prepare(`
      UPDATE tickets SET assignee_id = ?, status = 'PROCESSING',
        accepted_at = ?, expires_at = ?, waiting_expires_at = NULL
        WHERE id = ? AND status = 'WAITING' AND (assignee_id IS NULL OR assignee_id = ?)
          AND (waiting_expires_at IS NULL OR waiting_expires_at > ?)
    `).run(agentId, acceptedAt, expiresAt, ticketId, agentId, acceptedAt);
    return result.changes === 1 ? this.getTicket(ticketId) : null;
  }

  routeTicket(ticketId: string, agent: Account, target: Account | null): { ticket: Ticket; message: Message } | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.getTicket(ticketId);
      if (!current || current.status !== 'PROCESSING' || current.assigneeId !== agent.id) { this.db.exec('ROLLBACK'); return null; }
      if (target && (!['AGENT', 'ROBOT'].includes(target.role) || target.status !== 'ACTIVE' || target.projectId !== current.projectId
        || target.id === agent.id || target.id === current.initiatorId)) throw new BusinessError('INVALID_TRANSFER_TARGET', '请选择同项目其他正常企业成员或 AI，不能转回发起账号');
      const project = this.getProject(current.projectId)!;
      const automatic = target?.role === 'ROBOT';
      const routedAt = now();
      this.db.prepare(`UPDATE tickets SET status = ?, assignee_id = ?, transferred = ?, target_account_id = ?,
        accepted_at = ?, expires_at = ?, waiting_expires_at = ? WHERE id = ?`)
        .run(automatic ? 'PROCESSING' : 'WAITING', target?.id ?? null, target ? 1 : 0, target?.id ?? null,
          automatic ? routedAt : null, automatic ? new Date(Date.parse(routedAt) + project.idleTimeoutMinutes * 60000).toISOString() : null,
          !automatic && project.waitingTimeoutMinutes ? new Date(Date.parse(routedAt) + project.waitingTimeoutMinutes * 60000).toISOString() : null, ticketId);
      const message = this.insertMessage({ ticketId, senderId: agent.id, senderType: 'SYSTEM', senderName: '系统',
        content: target ? `${agent.displayName} 将工单转交给 ${target.displayName}` : `${agent.displayName} 释放了工单，等待项目内其他企业成员处理` }, false);
      this.db.prepare('UPDATE tickets SET last_message_at = ? WHERE id = ?').run(message.createdAt, ticketId);
      const ticket = this.getTicket(ticketId)!;
      this.enqueueWebhookEvent({ projectId: ticket.projectId, ticketId, robotId: ticket.robotId,
        eventType: target ? 'ticket.transferred' : 'ticket.released', data: { ticket, message } });
      if (automatic) this.enqueueWebhookEvent({ projectId: ticket.projectId, ticketId, robotId: ticket.robotId, eventType: 'ticket.processing',
        data: { ticket, agent: { id: target.id, displayName: target.displayName, role: target.role } } });
      this.db.exec('COMMIT');
      return { ticket, message };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  decideTicket(ticketId: string, agent: Account, option: string | null, input: string, attachmentIds: string[] = [], idempotencyKey?: string, metadata?: MessageMetadata | null): { ticket: Ticket; message: Message } | null {
    const scope = `ticket.decision:${ticketId}`, body = { option, input, attachmentIds, ...(metadata != null ? { metadata } : {}) };
    const replay = this.files.replay<{ ticket: Ticket; message: Message }>(agent.id, scope, idempotencyKey, body);
    if (replay) return replay;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.getTicket(ticketId);
      if (!current || current.type !== 'APPROVAL' || current.status !== 'PROCESSING' || current.assigneeId !== agent.id) { this.db.exec('ROLLBACK'); return null; }
      if (!option || !current.options.includes(option)) throw new BusinessError('INVALID_DECISION', '必须选择一项有效的审批选项');
      input = input.trim();
      if (option === APPROVAL_OTHER_OPTION && !input) throw new BusinessError('INVALID_DECISION', '选择“其他”时必须填写内容');
      if (option !== APPROVAL_OTHER_OPTION && input) throw new BusinessError('INVALID_DECISION', '仅选择“其他”时可以填写内容');
      const decision: NonNullable<Ticket['decision']> = { option, input, agentId: agent.id, decidedAt: now() };
      this.db.prepare('UPDATE tickets SET decision_identity = ? WHERE id = ?').run(JSON.stringify(identity(agent)), ticketId);
      const message = this.insertMessage({ ticketId, senderId: agent.id, senderType: agent.role === 'ROBOT' ? 'ROBOT' : 'AGENT', senderName: agent.displayName,
        content: `审批结果：${[option, input].filter(Boolean).join('；')}`, metadata, attachmentIds }, false);
      this.db.prepare("UPDATE tickets SET decision = ?, status = 'CLOSED_MANUAL', closed_at = ?, close_reason = '审批已完成', last_message_at = ? WHERE id = ?")
        .run(JSON.stringify(decision), decision.decidedAt, message.createdAt, ticketId);
      const ticket = this.getTicket(ticketId)!;
      for (const eventType of [agent.role === 'ROBOT' ? 'ticket.message.robot' : 'ticket.message.agent', 'ticket.approval.completed', 'ticket.closed.manual'] as const) {
        this.enqueueWebhookEvent({ projectId: ticket.projectId, ticketId, robotId: ticket.robotId, eventType, data: { ticket, message, decision } });
      }
      this.files.remember(agent.id, scope, idempotencyKey, body, { ticket, message });
      this.db.exec('COMMIT');
      return { ticket, message };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private insertMessage(input: { ticketId: string; senderId: string; senderType: SenderType; senderName: string; content: string; metadata?: MessageMetadata | null; attachmentIds?: string[] }, touch = true): Message {
    const metadata = serializeMetadata(input.metadata);
    const sender = this.getAccount(input.senderId);
    const message: Message = {
      metadata: metadata === null ? null : JSON.parse(metadata) as MessageMetadata,
      attachments: [],
      sender: identity(sender),
      senderAvatarUrl: sender?.avatarUrl, senderAvatarColor: sender?.avatarColor,
      id: randomUUID(), ticketId: input.ticketId, senderId: input.senderId, senderType: input.senderType,
      senderName: input.senderName, content: input.content, createdAt: now(),
    };
    this.db.prepare(`INSERT INTO messages (id, ticket_id, sender_id, sender_type, sender_name, content, created_at, sender_identity, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      message.id, message.ticketId, message.senderId, message.senderType, message.senderName,
      message.content, message.createdAt, JSON.stringify(message.sender), metadata,
    );
    if (input.attachmentIds?.length) {
      const ticket = this.getTicket(input.ticketId)!;
      if (!sender || !hasPermission(sender, 'file.send')) throw new BusinessError('PERMISSION_DENIED', '当前角色没有发送文件权限');
      message.attachments = this.files.bind(input.attachmentIds, message.id, ticket.projectId, input.senderId);
    }
    if (touch) this.touchTicket(input.ticketId, message.createdAt);
    return message;
  }

  addMessage(input: { ticketId: string; senderId: string; senderType: SenderType; senderName: string; content: string; metadata?: MessageMetadata | null; attachmentIds?: string[]; idempotencyKey?: string }): Message | null {
    const scope = `message.create:${input.ticketId}`;
    const body = { content: input.content, attachmentIds: input.attachmentIds ?? [], ...(input.metadata != null ? { metadata: input.metadata } : {}) };
    const replay = this.files.replay<Message>(input.senderId, scope, input.idempotencyKey, body);
    if (replay) return replay;
    const ticket = this.getTicket(input.ticketId);
    if (!ticket || ticket.status !== 'PROCESSING') return null;
    this.db.exec('BEGIN');
    try {
      const message = this.insertMessage(input);
      const updatedTicket = this.getTicket(input.ticketId)!;
      this.enqueueWebhookEvent({
        projectId: updatedTicket.projectId, ticketId: updatedTicket.id, robotId: updatedTicket.robotId,
        eventType: input.senderType === 'AGENT' ? 'ticket.message.agent' : 'ticket.message.robot',
        data: { ticket: updatedTicket, message },
      });
      this.files.remember(input.senderId, scope, input.idempotencyKey, body, message);
      this.db.exec('COMMIT');
      return message;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private touchTicket(ticketId: string, at: string): void {
    const project = this.db.prepare(`SELECT p.idle_timeout_minutes FROM tickets t JOIN projects p ON p.id = t.project_id WHERE t.id = ?`).get(ticketId) as Row;
    const expiresAt = new Date(new Date(at).getTime() + Number(project.idle_timeout_minutes) * 60_000).toISOString();
    this.db.prepare(`UPDATE tickets SET last_message_at = ?, expires_at = ? WHERE id = ? AND status = 'PROCESSING'`)
      .run(at, expiresAt, ticketId);
  }

  listMessages(ticketId: string): Message[] {
    return (this.db.prepare(`SELECT m.*, a.avatar_url, a.avatar_color FROM messages m LEFT JOIN accounts a ON a.id = m.sender_id
      WHERE ticket_id = ? ORDER BY m.created_at, m.rowid`).all(ticketId) as Row[]).map(row => ({
        ...mapMessage(row), attachments: this.files.forMessage(String(row.id)), senderAvatarUrl: row.avatar_url ? String(row.avatar_url) : null, senderAvatarColor: row.avatar_color ? String(row.avatar_color) : undefined,
      }));
  }

  private closeTicketMatching(input: {
    ticketId: string;
    status: 'CLOSED_MANUAL' | 'CLOSED_TIMEOUT';
    reason: string;
    allowedStatuses: Array<'WAITING' | 'PROCESSING'>;
    assigneeId?: string;
    robotId?: string;
    initiatorId?: string;
    requireExpired?: boolean;
  }): Ticket | null {
    const statusPlaceholders = input.allowedStatuses.map(() => '?').join(', ');
    const clauses = ['id = ?', `status IN (${statusPlaceholders})`];
    const args: string[] = [input.status, now(), input.reason, input.ticketId, ...input.allowedStatuses];
    if (input.assigneeId) { clauses.push('assignee_id = ?'); args.push(input.assigneeId); }
    if (input.robotId) { clauses.push('robot_id = ?'); args.push(input.robotId); }
    if (input.initiatorId) { clauses.push('initiator_id = ?'); args.push(input.initiatorId); }
    if (input.requireExpired) {
      clauses.push('expires_at <= ?');
      args.push(now());
    }
    this.db.exec('BEGIN');
    try {
      const result = this.db.prepare(`UPDATE tickets SET status = ?, closed_at = ?, close_reason = ? WHERE ${clauses.join(' AND ')}`).run(...args);
      if (result.changes !== 1) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const ticket = this.getTicket(input.ticketId)!;
      this.enqueueWebhookEvent({
        projectId: ticket.projectId, ticketId: ticket.id, robotId: ticket.robotId,
        eventType: input.status === 'CLOSED_MANUAL' ? 'ticket.closed.manual' : 'ticket.closed.timeout',
        data: { ticket, reason: input.reason },
      });
      this.db.exec('COMMIT');
      return ticket;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  closeTicket(ticketId: string, status: 'CLOSED_MANUAL' | 'CLOSED_TIMEOUT', reason: string, assigneeId?: string): Ticket | null {
    return this.closeTicketMatching({
      ticketId, status, reason, assigneeId, allowedStatuses: ['PROCESSING'], requireExpired: status === 'CLOSED_TIMEOUT',
    });
  }

  closeTicketByInitiator(ticketId: string, initiatorId: string): Ticket | null {
    return this.closeTicketMatching({ ticketId, initiatorId, status: 'CLOSED_MANUAL', reason: '发起人主动结束', allowedStatuses: ['WAITING', 'PROCESSING'] });
  }

  closeTicketByRobotWithMessage(input: {
    ticketId: string;
    robotId: string;
    senderName: string;
    content: string;
    metadata?: MessageMetadata | null;
  }): { ticket: Ticket; message: Message } | null {
    this.db.exec('BEGIN');
    try {
      const current = this.getTicket(input.ticketId);
      if (!current || (current.initiatorId !== input.robotId && current.targetAccountId !== input.robotId) || !['WAITING', 'PROCESSING'].includes(current.status)) {
        this.db.exec('ROLLBACK');
        return null;
      }

      const message = this.insertMessage({
        ticketId: current.id,
        senderId: input.robotId,
        senderType: 'ROBOT',
        senderName: input.senderName,
        content: input.content,
        metadata: input.metadata,
      }, false);
      this.db.prepare('UPDATE tickets SET last_message_at = ? WHERE id = ?').run(message.createdAt, current.id);
      const ticketWithMessage = this.getTicket(current.id)!;
      this.enqueueWebhookEvent({
        projectId: current.projectId,
        ticketId: current.id,
        robotId: current.robotId,
        eventType: 'ticket.message.robot',
        data: { ticket: ticketWithMessage, message },
      });

      const closeReason = `AI 主动结束：${input.content}`;
      const result = this.db.prepare(`
        UPDATE tickets SET status = 'CLOSED_MANUAL', closed_at = ?, close_reason = ?
        WHERE id = ? AND (initiator_id = ? OR target_account_id = ?) AND status IN ('WAITING', 'PROCESSING')
      `).run(now(), closeReason, current.id, input.robotId, input.robotId);
      if (result.changes !== 1) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const closed = this.getTicket(current.id)!;
      this.enqueueWebhookEvent({
        projectId: closed.projectId,
        ticketId: closed.id,
        robotId: closed.robotId,
        eventType: 'ticket.closed.manual',
        data: { ticket: closed, reason: closeReason },
      });
      this.db.exec('COMMIT');
      return { ticket: closed, message };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  closeExpiredTickets(): Ticket[] {
    const rows = this.db.prepare(`SELECT id FROM tickets WHERE status = 'PROCESSING' AND expires_at <= ?`).all(now()) as Row[];
    const closed = rows.flatMap(row => {
      const current = this.getTicket(String(row.id))!;
      const ticket = this.closeTicket(String(row.id), 'CLOSED_TIMEOUT', `${current.idleTimeoutMinutes ?? 20} 分钟无消息自动结束`);
      return ticket ? [ticket] : [];
    });
    const waiting = this.db.prepare("SELECT id FROM tickets WHERE status = 'WAITING' AND waiting_expires_at <= ?").all(now()) as Row[];
    for (const row of waiting) {
      const ticket = this.closeTicketMatching({ ticketId: String(row.id), status: 'CLOSED_TIMEOUT', reason: '待处理超时自动结束', allowedStatuses: ['WAITING'] });
      if (ticket) closed.push(ticket);
    }
    return closed;
  }

  listWebhooks(projectId: string): ProjectWebhook[] {
    return (this.db.prepare('SELECT * FROM project_webhooks WHERE project_id = ? ORDER BY created_at DESC').all(projectId) as Row[]).map(mapWebhook);
  }

  getWebhook(id: string): ProjectWebhook | null {
    const row = this.db.prepare('SELECT * FROM project_webhooks WHERE id = ?').get(id) as Row | undefined;
    return row ? mapWebhook(row) : null;
  }

  getWebhookSigningSecretEncrypted(id: string, projectId: string): string | null {
    const row = this.db.prepare('SELECT signing_secret_encrypted FROM project_webhooks WHERE id = ? AND project_id = ?')
      .get(id, projectId) as Row | undefined;
    return row ? String(row.signing_secret_encrypted) : null;
  }

  createWebhook(input: {
    projectId: string; name: string; url: string; signingSecretEncrypted: string;
    eventTypes: WebhookEventType[]; robotId?: string | null; timeoutSeconds: number; maxRetries: number;
  }): ProjectWebhook {
    const id = randomUUID();
    const createdAt = now();
    this.db.prepare(`
      INSERT INTO project_webhooks
        (id, project_id, name, url, signing_secret_encrypted, event_types, robot_id, status, timeout_seconds, max_retries, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
    `).run(
      id, input.projectId, input.name, input.url, input.signingSecretEncrypted, JSON.stringify(input.eventTypes),
      input.robotId ?? null, input.timeoutSeconds, input.maxRetries, createdAt, createdAt,
    );
    return this.getWebhook(id)!;
  }

  updateWebhook(id: string, input: {
    name?: string; url?: string; eventTypes?: WebhookEventType[]; robotId?: string | null;
    status?: ProjectWebhook['status']; timeoutSeconds?: number; maxRetries?: number;
  }): ProjectWebhook | null {
    const current = this.getWebhook(id);
    if (!current) return null;
    this.db.prepare(`
      UPDATE project_webhooks SET name = ?, url = ?, event_types = ?, robot_id = ?, status = ?,
        timeout_seconds = ?, max_retries = ?, updated_at = ? WHERE id = ?
    `).run(
      input.name ?? current.name, input.url ?? current.url, JSON.stringify(input.eventTypes ?? current.eventTypes),
      input.robotId === undefined ? current.robotId : input.robotId, input.status ?? current.status,
      input.timeoutSeconds ?? current.timeoutSeconds, input.maxRetries ?? current.maxRetries, now(), id,
    );
    return this.getWebhook(id);
  }

  deleteWebhook(id: string): boolean {
    return this.db.prepare('DELETE FROM project_webhooks WHERE id = ?').run(id).changes === 1;
  }

  enqueueWebhookEvent(input: {
    projectId: string; ticketId?: string | null; robotId?: string | null;
    eventType: WebhookEvent['eventType']; data: Record<string, unknown>; webhookId?: string;
  }): { event: WebhookEvent; deliveryIds: string[] } {
    const legacyActor = input.data.agent as { id?: string } | undefined;
    if (legacyActor?.id) {
      const actor = identity(this.getAccount(legacyActor.id));
      input = { ...input, data: { ...input.data, agent: { ...legacyActor, ...actor }, actor } };
    } else {
      const message = input.data.message as Message | undefined;
      if (message?.sender) input = { ...input, data: { ...input.data, actor: message.sender } };
    }
    const id = randomUUID();
    const createdAt = now();
    const sequenceRow = input.ticketId
      ? this.db.prepare('SELECT COALESCE(MAX(sequence), 0) + 1 sequence FROM outbox_events WHERE ticket_id = ?').get(input.ticketId) as Row
      : { sequence: 1 };
    const sequence = Number(sequenceRow.sequence);
    this.db.prepare(`
      INSERT INTO outbox_events (id, project_id, ticket_id, robot_id, event_type, sequence, payload, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, input.projectId, input.ticketId ?? null, input.robotId ?? null, input.eventType, sequence, JSON.stringify(input.data), createdAt);

    const candidates = input.webhookId
      ? (this.db.prepare(`SELECT * FROM project_webhooks WHERE id = ? AND project_id = ? AND status = 'ACTIVE'`).all(input.webhookId, input.projectId) as Row[])
      : (this.db.prepare(`SELECT * FROM project_webhooks WHERE project_id = ? AND status = 'ACTIVE' AND (robot_id IS NULL OR robot_id = ?
          OR robot_id IN (SELECT a.id FROM accounts a JOIN tickets t ON (a.id = t.initiator_id OR a.id = t.target_account_id) WHERE t.id = ? AND a.role = 'ROBOT'))`)
        .all(input.projectId, input.robotId ?? null, input.ticketId ?? null) as Row[]);
    const webhooks = candidates.filter(row => (!row.robot_id || this.aiWebhookAllowed(String(row.robot_id), input.ticketId ?? null))
      && (input.eventType === 'webhook.test' || (JSON.parse(String(row.event_types)) as string[]).includes(input.eventType)));
    const deliveryIds: string[] = [];
    const insert = this.db.prepare(`
      INSERT INTO webhook_deliveries
        (id, event_id, webhook_id, status, attempt_count, next_attempt_at, created_at, updated_at)
      VALUES (?, ?, ?, 'PENDING', 0, ?, ?, ?)
    `);
    for (const webhook of webhooks) {
      const deliveryId = randomUUID();
      insert.run(deliveryId, id, String(webhook.id), createdAt, createdAt, createdAt);
      deliveryIds.push(deliveryId);
    }
    const eventRow = this.db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(id) as Row;
    return { event: mapWebhookEvent(eventRow), deliveryIds };
  }

  getWebhookDelivery(id: string): WebhookDelivery | null {
    const row = this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id) as Row | undefined;
    return row ? mapWebhookDelivery(row) : null;
  }

  aiWebhookAllowed(robotId: string, ticketId: string | null): boolean {
    const account = this.getAccount(robotId);
    if (!account || account.status !== 'ACTIVE' || !hasPermission(account, 'ai.read')) return false;
    const ticket = ticketId ? this.getTicket(ticketId) : null;
    return !ticketId || Boolean(ticket && account.projectId === ticket.projectId && [ticket.initiatorId, ticket.targetAccountId].includes(account.id));
  }

  getWebhookDeliveryContext(id: string): WebhookDeliveryContext | null {
    const deliveryRow = this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id) as Row | undefined;
    if (!deliveryRow) return null;
    const webhookRow = this.db.prepare('SELECT * FROM project_webhooks WHERE id = ?').get(String(deliveryRow.webhook_id)) as Row | undefined;
    const eventRow = this.db.prepare('SELECT * FROM outbox_events WHERE id = ?').get(String(deliveryRow.event_id)) as Row | undefined;
    if (!webhookRow || !eventRow) return null;
    return {
      ...mapWebhookDelivery(deliveryRow), webhook: mapWebhook(webhookRow), event: mapWebhookEvent(eventRow),
      signingSecretEncrypted: String(webhookRow.signing_secret_encrypted),
    };
  }

  claimDueWebhookDeliveries(limit = 20): WebhookDeliveryContext[] {
    const dueAt = now();
    const staleAt = new Date(Date.now() - 5 * 60_000).toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db.prepare(`
        SELECT id FROM webhook_deliveries
        WHERE ((status IN ('PENDING', 'RETRY') AND next_attempt_at <= ?)
          OR (status = 'DELIVERING' AND locked_at <= ?))
        ORDER BY next_attempt_at LIMIT ?
      `).all(dueAt, staleAt, limit) as Row[];
      const lockedAt = now();
      const claim = this.db.prepare(`UPDATE webhook_deliveries SET status = 'DELIVERING', locked_at = ?, updated_at = ? WHERE id = ?`);
      for (const row of rows) claim.run(lockedAt, lockedAt, String(row.id));
      this.db.exec('COMMIT');
      return rows.flatMap(row => {
        const context = this.getWebhookDeliveryContext(String(row.id));
        return context ? [context] : [];
      });
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  claimWebhookDelivery(id: string): WebhookDeliveryContext | null {
    const claimedAt = now();
    const result = this.db.prepare(`
      UPDATE webhook_deliveries SET status = 'DELIVERING', locked_at = ?, updated_at = ?
      WHERE id = ? AND status IN ('PENDING', 'RETRY')
    `).run(claimedAt, claimedAt, id);
    return result.changes === 1 ? this.getWebhookDeliveryContext(id) : null;
  }

  completeWebhookDelivery(input: {
    id: string; status: 'DELIVERED' | 'RETRY' | 'FAILED'; attemptCount: number; nextAttemptAt: string;
    responseStatus?: number | null; responseBodyPreview?: string | null; lastError?: string | null;
  }): WebhookDelivery | null {
    const deliveredAt = input.status === 'DELIVERED' ? now() : null;
    const updatedAt = now();
    this.db.prepare(`
      UPDATE webhook_deliveries SET status = ?, attempt_count = ?, next_attempt_at = ?, response_status = ?,
        response_body_preview = ?, last_error = ?, delivered_at = ?, locked_at = NULL, updated_at = ? WHERE id = ?
    `).run(
      input.status, input.attemptCount, input.nextAttemptAt, input.responseStatus ?? null,
      input.responseBodyPreview ?? null, input.lastError ?? null, deliveredAt, updatedAt, input.id,
    );
    return this.getWebhookDelivery(input.id);
  }

  listWebhookDeliveries(webhookId: string, limit = 50): WebhookDelivery[] {
    return (this.db.prepare(`
      SELECT d.*, e.event_type, e.ticket_id, w.name webhook_name
      FROM webhook_deliveries d JOIN outbox_events e ON e.id = d.event_id
      JOIN project_webhooks w ON w.id = d.webhook_id
      WHERE d.webhook_id = ? ORDER BY d.created_at DESC LIMIT ?
    `).all(webhookId, limit) as Row[]).map(mapWebhookDelivery);
  }

  retryWebhookDelivery(id: string): WebhookDelivery | null {
    const updatedAt = now();
    const result = this.db.prepare(`
      UPDATE webhook_deliveries SET status = 'PENDING', attempt_count = 0, next_attempt_at = ?,
        response_status = NULL, response_body_preview = NULL, last_error = NULL,
        delivered_at = NULL, locked_at = NULL, updated_at = ? WHERE id = ?
    `).run(updatedAt, updatedAt, id);
    return result.changes === 1 ? this.getWebhookDelivery(id) : null;
  }
}
