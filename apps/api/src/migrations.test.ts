import { afterEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { Store } from './db.js';
import { removeRetiredColumns } from './migrations.js';
import { createApplication } from './server.js';
import { encryptAccountApiKey, hashPassword, hashToken } from './security.js';

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const retired = ['code', 'openim_user_id', 'openim_group_id', 'openim_message_id'];
const columns = (db: DatabaseSync, table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(row => row.name);

function legacyDatabase(path: string) {
  const db = new DatabaseSync(path);
  // Independent fixture matching the previously deployed schema, including UNIQUE
  // transport fields, role assignments, opaque credentials, and tied timestamps.
  db.exec(`CREATE TABLE projects (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    idle_timeout_minutes INTEGER NOT NULL DEFAULT 20, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL,
    waiting_timeout_minutes INTEGER NOT NULL DEFAULT 0, max_open_tickets_per_ai INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE permission_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL, role_type TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(role_type, name));
    CREATE TABLE role_defaults (role_type TEXT PRIMARY KEY, role_id TEXT NOT NULL REFERENCES permission_roles(id));
    CREATE TABLE accounts (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id), username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL, role TEXT NOT NULL, password_hash TEXT, api_key_hash TEXT UNIQUE,
      openim_user_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'ACTIVE', created_at TEXT NOT NULL,
      api_key_encrypted TEXT, description TEXT NOT NULL DEFAULT '', avatar_url TEXT,
      avatar_color TEXT NOT NULL DEFAULT '#175CD3', role_id TEXT REFERENCES permission_roles(id));
    CREATE TABLE tickets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      robot_id TEXT NOT NULL REFERENCES accounts(id), assignee_id TEXT REFERENCES accounts(id), title TEXT NOT NULL,
      status TEXT NOT NULL, openim_group_id TEXT, last_message_at TEXT NOT NULL, expires_at TEXT,
      accepted_at TEXT, closed_at TEXT, close_reason TEXT, created_at TEXT NOT NULL);
    CREATE TABLE messages (id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL REFERENCES tickets(id),
      sender_id TEXT NOT NULL, sender_type TEXT NOT NULL, sender_name TEXT NOT NULL,
      content TEXT NOT NULL, openim_message_id TEXT UNIQUE, created_at TEXT NOT NULL);
    CREATE INDEX idx_legacy_sender ON messages(sender_id);`);
  const project = randomUUID(), ai = randomUUID(), member = randomUUID(), ticket = randomUUID(), role = randomUUID();
  const at = '2026-12-02T00:00:00.000Z';
  const key = 'migration-ai-key', passwordHash = hashPassword('migration-password');
  db.prepare('INSERT INTO projects VALUES (?, ?, ?, 999, ?, ?, 999, 8)').run(project, 'unused-code', '已有项目', 'ACTIVE', at);
  db.prepare('INSERT INTO permission_roles VALUES (?, ?, ?, ?, ?, ?)').run(role, '自定义成员', 'MEMBER', '旧角色说明', '["ticket.read"]', at);
  db.prepare('INSERT INTO role_defaults VALUES (?, ?)').run('MEMBER', role);
  const insert = db.prepare(`INSERT INTO accounts (id, project_id, username, display_name, role, password_hash,
    api_key_hash, api_key_encrypted, openim_user_id, status, created_at, description, role_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`);
  insert.run(ai, project, 'legacy-ai', '已有 AI', 'ROBOT', null, hashToken(key), encryptAccountApiKey(key), 'unused-ai-id', at, 'AI 职责', null);
  insert.run(member, project, 'legacy-member', '已有成员', 'AGENT', passwordHash, null, null, 'unused-member-id', at, '成员职责', role);
  db.prepare(`INSERT INTO tickets (id, project_id, robot_id, assignee_id, title, status, openim_group_id,
    last_message_at, accepted_at, created_at) VALUES (?, ?, ?, ?, '原有对话', 'PROCESSING', 'unused-group', ?, ?, ?)`).run(ticket, project, ai, member, at, at, at);
  const message = db.prepare('INSERT INTO messages (rowid, id, ticket_id, sender_id, sender_type, sender_name, content, openim_message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  message.run(20, randomUUID(), ticket, member, 'AGENT', '已有成员', '第二条', 'unused-message-2', at);
  message.run(10, randomUUID(), ticket, ai, 'ROBOT', '已有 AI', '第一条', 'unused-message-1', at);
  return { db, project, ai, member, ticket, role, key, passwordHash };
}

describe('V1 cleanup and database upgrades', () => {
  it('installs without retired fields or a simulated transport and removes the empty callback', async () => {
    const store = new Store(':memory:');
    store.initializeAdministrator({ username: 'cleanup-admin', password: 'cleanup-password' });
    const application = createApplication({ store });
    cleanups.push(() => { store.db.close(); });
    cleanups.push(() => new Promise<void>(resolve => application.io.close(() => resolve())));
    for (const table of ['projects', 'accounts', 'tickets', 'messages']) expect(columns(store.db, table).some(name => retired.includes(name))).toBe(false);
    expect(store.listProjects()).toEqual([]);
    expect(store.db.prepare('SELECT COUNT(*) count FROM accounts').get()?.count).toBe(1);
    expect(store.roles.list()).toHaveLength(2);
    const health = await request(application.app).get('/api/health').expect(200);
    expect(Object.keys(health.body).sort()).toEqual(['ok', 'time']);
    await request(application.app).post('/api/webhooks/openim/after-send-group').send({}).expect(404);
  });

  it('preserves credentials, role permissions, message order, indexes and foreign keys through repeatable upgrades', () => {
    const directory = mkdtempSync(join(tmpdir(), 'v1-cleanup-'));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, 'legacy.sqlite');
    const legacy = legacyDatabase(path);
    const original = ['projects', 'accounts', 'tickets', 'messages', 'permission_roles', 'role_defaults'].map(table => {
      const rows = legacy.db.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all();
      return { table, rows: rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) =>
        !retired.includes(key) && !(table === 'accounts' && key === 'role_id')))) };
    });
    legacy.db.close();
    const store = new Store(path);
    for (const { table, rows } of original) {
      const keys = Object.keys(rows[0]!);
      const saved = store.db.prepare(`SELECT ${keys.join(', ')} FROM ${table} WHERE rowid <= ? ORDER BY rowid`).all(Math.max(...rows.map(row => Number(row.rowid))));
      expect(saved).toEqual(rows);
    }
    expect(store.getAccount(legacy.member)).toMatchObject({ roleId: legacy.role, description: '成员职责', permissions: ['ticket.read'] });
    expect(store.robotByApiKey(legacy.key)?.id).toBe(legacy.ai);
    expect(store.db.prepare('SELECT password_hash FROM accounts WHERE id = ?').get(legacy.member)?.password_hash).toBe(legacy.passwordHash);
    expect(store.getProject(legacy.project)).toMatchObject({ idleTimeoutMinutes: 999, waitingTimeoutMinutes: 999 });
    expect(store.listMessages(legacy.ticket).map(message => message.content)).toEqual(['第一条', '第二条']);
    expect(store.listMessages(legacy.ticket).map(message => message.metadata)).toEqual([null, null]);
    expect(store.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_legacy_sender'").get()).toBeTruthy();
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(store.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    for (const table of ['projects', 'accounts', 'tickets', 'messages']) expect(columns(store.db, table).some(name => retired.includes(name))).toBe(false);
    store.createAccount({ projectId: legacy.project, username: 'after-upgrade', displayName: '新增 AI', role: 'ROBOT' });
    store.addMessage({ ticketId: legacy.ticket, senderId: legacy.ai, senderType: 'ROBOT', senderName: '已有 AI', content: '升级后消息', metadata: { businessReference: '业务记录' } });
    store.db.close();
    const reopened = new Store(path);
    expect(reopened.getAccount(legacy.member)?.roleId).toBe(legacy.role);
    expect(reopened.listMessages(legacy.ticket)).toHaveLength(3);
    expect(reopened.listMessages(legacy.ticket).map(message => message.metadata)).toEqual([null, null, { businessReference: '业务记录' }]);
    expect(reopened.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    reopened.db.close();
  });

  it('rolls back table replacement if legacy data fails the foreign-key check', () => {
    const { db, ai } = legacyDatabase(':memory:');
    cleanups.push(() => db.close());
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('UPDATE accounts SET project_id = ? WHERE id = ?').run('missing-project', ai);
    db.exec('PRAGMA foreign_keys = ON');
    expect(() => removeRetiredColumns(db)).toThrow('外键检查');
    expect(columns(db, 'accounts')).toContain('openim_user_id');
    expect(columns(db, 'projects')).toContain('code');
    expect(db.prepare('SELECT COUNT(*) count FROM messages').get()?.count).toBe(2);
    expect(db.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'v1_cleanup_%'").all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
  });
});
