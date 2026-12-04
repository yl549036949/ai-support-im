import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createToken, decryptAccountApiKey, encryptAccountApiKey, hashToken } from '../security.js';

export class MemoryError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export interface MemorySpace {
  id: string; name: string; kind: 'AI' | 'SHARED'; ownerId: string | null; projectId: string | null;
  status: 'ACTIVE' | 'DISABLED'; keyPrefix: string | null; hasKey: boolean; createdAt: string;
}
export interface AiMemoryIdentity { accountId: string; projectId: string; displayName: string; permissions: string[] }
type Row = Record<string, unknown>;
function map(row: Row): MemorySpace {
  return { id: String(row.id), name: String(row.name), kind: row.kind as MemorySpace['kind'],
    ownerId: row.owner_id ? String(row.owner_id) : null, projectId: row.project_id ? String(row.project_id) : null,
    status: row.status as MemorySpace['status'], keyPrefix: row.key_prefix ? String(row.key_prefix) : null,
    hasKey: Boolean(row.key_hash), createdAt: String(row.created_at) };
}

export class MemoryStore {
  readonly db: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS memory_spaces (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, owner_id TEXT, project_id TEXT,
        status TEXT NOT NULL DEFAULT 'ACTIVE', key_hash TEXT UNIQUE, key_encrypted TEXT, key_prefix TEXT,
        created_at TEXT NOT NULL, UNIQUE(kind, owner_id, project_id));
      CREATE TABLE IF NOT EXISTS memory_settings (id INTEGER PRIMARY KEY CHECK(id=1), encrypted TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_embedding_binding (id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT NOT NULL);`);
  }
  list(): MemorySpace[] { return this.db.prepare('SELECT * FROM memory_spaces ORDER BY created_at DESC,id').all().map(map); }
  get(id: string): MemorySpace {
    const row = this.db.prepare('SELECT * FROM memory_spaces WHERE id=?').get(id);
    if (!row) throw new MemoryError(404, 'MEMORY_SPACE_NOT_FOUND', '记忆空间不存在');
    return map(row);
  }
  ai(identity: AiMemoryIdentity): MemorySpace {
    this.db.prepare("INSERT OR IGNORE INTO memory_spaces(id,name,kind,owner_id,project_id,created_at) VALUES (?,?,'AI',?,?,?)")
      .run(randomUUID(), identity.displayName, identity.accountId, identity.projectId, new Date().toISOString());
    return map(this.db.prepare("SELECT * FROM memory_spaces WHERE kind='AI' AND owner_id=? AND project_id=?").get(identity.accountId, identity.projectId)!);
  }
  shared(name: string): { space: MemorySpace; apiKey: string } {
    const id = randomUUID(), apiKey = createToken('memory');
    this.db.prepare("INSERT INTO memory_spaces(id,name,kind,key_hash,key_encrypted,key_prefix,created_at) VALUES (?,?,'SHARED',?,?,?,?)")
      .run(id, name, hashToken(apiKey), encryptAccountApiKey(apiKey), apiKey.slice(0, 14), new Date().toISOString());
    return { space: this.get(id), apiKey };
  }
  byKey(key: string): MemorySpace | null {
    const row = this.db.prepare('SELECT * FROM memory_spaces WHERE key_hash=?').get(hashToken(key));
    return row ? map(row) : null;
  }
  update(id: string, input: { name?: string; status?: 'ACTIVE' | 'DISABLED' }): MemorySpace {
    this.get(id);
    this.db.prepare('UPDATE memory_spaces SET name=COALESCE(?,name),status=COALESCE(?,status) WHERE id=?').run(input.name ?? null, input.status ?? null, id);
    return this.get(id);
  }
  key(id: string): string {
    this.get(id);
    const row = this.db.prepare('SELECT key_encrypted FROM memory_spaces WHERE id=?').get(id)!;
    if (!row.key_encrypted) throw new MemoryError(404, 'MEMORY_KEY_NOT_FOUND', '此空间没有通用密钥');
    return decryptAccountApiKey(String(row.key_encrypted));
  }
  rotate(id: string): { space: MemorySpace; apiKey: string } {
    if (this.get(id).kind !== 'SHARED') throw new MemoryError(400, 'AI_KEY_MANAGED_BY_ACCOUNT', 'AI 密钥请在账号管理中重置');
    const apiKey = createToken('memory');
    this.db.prepare('UPDATE memory_spaces SET key_hash=?,key_encrypted=?,key_prefix=? WHERE id=?')
      .run(hashToken(apiKey), encryptAccountApiKey(apiKey), apiKey.slice(0, 14), id);
    return { space: this.get(id), apiKey };
  }
  revoke(id: string): void {
    if (this.get(id).kind !== 'SHARED') throw new MemoryError(400, 'AI_KEY_MANAGED_BY_ACCOUNT', 'AI 密钥由原账号管理');
    this.db.prepare('UPDATE memory_spaces SET key_hash=NULL,key_encrypted=NULL,key_prefix=NULL WHERE id=?').run(id);
  }
}
