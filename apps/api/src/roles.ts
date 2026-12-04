import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { allPermissions, capabilities, normalizePermissions, type RoleType } from './permissions.js';
import type { Account, AccountIdentity, PermissionRole } from './types.js';

type Row = Record<string, unknown>;
function mapRole(row: Row): PermissionRole {
  return { id: String(row.id), name: String(row.name), roleType: row.role_type as RoleType, description: String(row.description),
    permissions: JSON.parse(String(row.permissions)), isDefault: row.id === row.default_id, accountCount: Number(row.account_count), createdAt: String(row.created_at) };
}

export class RoleError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
export class RoleStore {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS permission_roles (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role_type TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      permissions TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(role_type, name));
      CREATE TABLE IF NOT EXISTS role_defaults (role_type TEXT PRIMARY KEY, role_id TEXT NOT NULL REFERENCES permission_roles(id));`);
    db.exec('CREATE TABLE IF NOT EXISTS permission_migrations (name TEXT PRIMARY KEY)');
    const add = (table: string, name: string, definition: string) => {
      if (!(db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some(row => row.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    };
    add('accounts', 'role_id', 'TEXT REFERENCES permission_roles(id)');
    add('messages', 'sender_identity', 'TEXT'); add('tickets', 'decision_identity', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_accounts_permission_role ON accounts(role_id, status)');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const type of ['MEMBER', 'AI'] as const) {
        let role = db.prepare('SELECT id FROM permission_roles WHERE role_type = ? ORDER BY created_at, id LIMIT 1').get(type) as Row | undefined;
        if (!role) {
          const id = randomUUID();
          db.prepare('INSERT INTO permission_roles VALUES (?, ?, ?, ?, ?, ?)').run(id, type === 'AI' ? '默认 AI 角色' : '默认企业角色', type, '', JSON.stringify(allPermissions(type)), new Date().toISOString());
          role = { id };
        }
        db.prepare('INSERT OR IGNORE INTO role_defaults VALUES (?, ?)').run(type, String(role.id));
        db.prepare('UPDATE accounts SET role_id = (SELECT role_id FROM role_defaults WHERE role_type = ?) WHERE role = ? AND role_id IS NULL AND status <> ?')
          .run(type, type === 'AI' ? 'ROBOT' : 'AGENT', 'DELETED');
      }
      if (db.prepare('INSERT OR IGNORE INTO permission_migrations VALUES (?)').run('file-permissions-v1').changes) {
        for (const role of this.list()) {
          const previous = allPermissions(role.roleType).filter(key => !key.startsWith('file.') && !key.startsWith('memory.'));
          if (role.permissions.length === previous.length && previous.every(key => role.permissions.includes(key))) {
            db.prepare('UPDATE permission_roles SET permissions = ? WHERE id = ?').run(JSON.stringify(allPermissions(role.roleType).filter(key => !key.startsWith('memory.'))), role.id);
          }
        }
      }
      if (db.prepare('INSERT OR IGNORE INTO permission_migrations VALUES (?)').run('memory-permissions-v1').changes) {
        for (const role of this.list('AI')) {
          const previous = allPermissions('AI').filter(key => !key.startsWith('memory.'));
          if (role.permissions.length === previous.length && previous.every(key => role.permissions.includes(key))) {
            db.prepare('UPDATE permission_roles SET permissions = ? WHERE id = ?').run(JSON.stringify(allPermissions('AI')), role.id);
          }
        }
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  list(type?: RoleType): PermissionRole[] {
    return (this.db.prepare(`SELECT r.*, d.role_id default_id,
      (SELECT COUNT(*) FROM accounts a WHERE a.role_id = r.id AND a.status <> 'DELETED') account_count
      FROM permission_roles r LEFT JOIN role_defaults d ON d.role_type = r.role_type
      ${type ? 'WHERE r.role_type = ?' : ''} ORDER BY r.role_type, r.created_at, r.id`).all(...(type ? [type] : [])) as Row[]).map(mapRole);
  }
  get(id: string): PermissionRole | null {
    const row = this.db.prepare(`SELECT r.*, d.role_id default_id,
      (SELECT COUNT(*) FROM accounts a WHERE a.role_id = r.id AND a.status <> 'DELETED') account_count
      FROM permission_roles r LEFT JOIN role_defaults d ON d.role_type = r.role_type WHERE r.id = ?`).get(id) as Row | undefined;
    return row ? mapRole(row) : null;
  }
  resolve(type: RoleType, id?: string): PermissionRole {
    const role = id ? this.get(id) : this.list(type).find(item => item.isDefault);
    if (!role) throw new RoleError('ROLE_NOT_FOUND', '角色不存在', 404);
    if (role.roleType !== type) throw new RoleError('ROLE_TYPE_MISMATCH', '角色类型与账号不匹配', 400);
    return role;
  }
  create(input: { name: string; roleType: RoleType; description?: string; permissions: string[]; isDefault?: boolean }): PermissionRole {
    const permissions = this.validPermissions(input.roleType, input.permissions);
    if (this.list(input.roleType).some(role => role.name === input.name)) throw new RoleError('ROLE_NAME_EXISTS', '同类型角色名称已存在');
    const id = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO permission_roles VALUES (?, ?, ?, ?, ?, ?)').run(id, input.name, input.roleType, input.description ?? '', JSON.stringify(permissions), new Date().toISOString());
      if (input.isDefault) this.db.prepare('UPDATE role_defaults SET role_id = ? WHERE role_type = ?').run(id, input.roleType);
      this.db.exec('COMMIT'); return this.get(id)!;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  update(id: string, input: { name?: string; description?: string; permissions?: string[]; isDefault?: boolean }): PermissionRole {
    const role = this.get(id); if (!role) throw new RoleError('ROLE_NOT_FOUND', '角色不存在', 404);
    const permissions = input.permissions ? this.validPermissions(role.roleType, input.permissions) : role.permissions;
    if (input.name && this.list(role.roleType).some(item => item.id !== id && item.name === input.name)) throw new RoleError('ROLE_NAME_EXISTS', '同类型角色名称已存在');
    if (input.isDefault === false && role.isDefault) throw new RoleError('DEFAULT_ROLE_REQUIRED', '请先将同类型其他角色设为默认');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('UPDATE permission_roles SET name = ?, description = ?, permissions = ? WHERE id = ?').run(input.name ?? role.name, input.description ?? role.description, JSON.stringify(permissions), id);
      if (input.isDefault) this.db.prepare('UPDATE role_defaults SET role_id = ? WHERE role_type = ?').run(id, role.roleType);
      this.db.exec('COMMIT'); return this.get(id)!;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  delete(id: string, replacementRoleId?: string): string[] {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const role = this.get(id); if (!role) throw new RoleError('ROLE_NOT_FOUND', '角色不存在', 404);
      if (this.list(role.roleType).length <= 1) throw new RoleError('LAST_ROLE', '每种类型至少保留一个角色');
      const accounts = this.db.prepare("SELECT id FROM accounts WHERE role_id = ? AND status <> 'DELETED'").all(id) as Row[];
      const replacement = replacementRoleId ? this.resolve(role.roleType, replacementRoleId) : null;
      if (replacement?.id === id) throw new RoleError('INVALID_REPLACEMENT_ROLE', '新角色不能是当前删除的角色', 400);
      if ((accounts.length || role.isDefault) && !replacement) throw new RoleError('ROLE_REPLACEMENT_REQUIRED', '请选择同类型的新角色后删除');
      if (replacement) this.db.prepare("UPDATE accounts SET role_id = ? WHERE role_id = ? AND status <> 'DELETED'").run(replacement.id, id);
      this.db.prepare("UPDATE accounts SET role_id = NULL WHERE role_id = ? AND status = 'DELETED'").run(id);
      if (role.isDefault) this.db.prepare('UPDATE role_defaults SET role_id = ? WHERE role_type = ?').run(replacement!.id, role.roleType);
      this.db.prepare('DELETE FROM permission_roles WHERE id = ?').run(id);
      this.db.exec('COMMIT'); return accounts.map(account => String(account.id));
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private validPermissions(type: RoleType, input: string[]) {
    try { return normalizePermissions(type, input); } catch { throw new RoleError('INVALID_PERMISSIONS', '角色包含不属于该类型的权限', 400); }
  }
  enrich(account: Account, roleId?: string | null): Account {
    const type = account.role === 'ADMIN' ? 'ADMIN' : account.role === 'ROBOT' ? 'AI' : 'MEMBER';
    const id = roleId === undefined ? (this.db.prepare('SELECT role_id FROM accounts WHERE id = ?').get(account.id) as Row | undefined)?.role_id : roleId;
    const role = type !== 'ADMIN' && id ? this.get(String(id)) : null;
    const roleInfo = role ? { id: role.id, name: role.name, roleType: role.roleType, description: role.description } : null;
    const result = { ...account, roleType: type, roleId: role?.id ?? null, roleInfo, permissions: role?.permissions ?? [] } as Account;
    return { ...result, capabilities: capabilities(result) };
  }
}
export function identity(account: Account | null): AccountIdentity | null {
  return account ? { id: account.id, username: account.username, displayName: account.displayName, description: account.description,
    roleType: account.roleType ?? (account.role === 'ADMIN' ? 'ADMIN' : account.role === 'ROBOT' ? 'AI' : 'MEMBER'), roleId: account.roleId ?? null, roleInfo: account.roleInfo ?? null } : null;
}
