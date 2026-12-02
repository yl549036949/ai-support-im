import { randomUUID, createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { FileAttachment } from './types.js';

export class FileError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export const FILE_FORMATS = [
  ['md', 'Markdown', 'text/markdown'], ['markdown', 'Markdown', 'text/markdown'],
  ['txt', '文本', 'text/plain'], ['log', '日志', 'text/plain'],
  ['csv', 'CSV 表格', 'text/csv'], ['tsv', 'TSV 表格', 'text/tab-separated-values'],
  ['xlsx', 'Excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['xls', 'Excel', 'application/vnd.ms-excel'],
  ['docx', 'Word', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], ['doc', 'Word', 'application/msword'],
  ['pptx', 'PowerPoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], ['ppt', 'PowerPoint', 'application/vnd.ms-powerpoint'],
  ['pdf', 'PDF', 'application/pdf'], ['rtf', '富文本', 'application/rtf'],
  ['odt', 'OpenDocument 文档', 'application/vnd.oasis.opendocument.text'], ['ods', 'OpenDocument 表格', 'application/vnd.oasis.opendocument.spreadsheet'], ['odp', 'OpenDocument 演示', 'application/vnd.oasis.opendocument.presentation'],
  ['wps', 'WPS 文字', 'application/vnd.ms-works'], ['et', 'WPS 表格', 'application/vnd.ms-excel'], ['dps', 'WPS 演示', 'application/vnd.ms-powerpoint'],
  ['png', 'PNG 图片', 'image/png'], ['jpg', 'JPEG 图片', 'image/jpeg'], ['jpeg', 'JPEG 图片', 'image/jpeg'], ['webp', 'WebP 图片', 'image/webp'],
] as const;
export const MEBIBYTE = 1024 * 1024;
export interface FileSettings { maxFileSizeMb: number; maxFilesPerMessage: number; totalQuotaMb: number; allowedExtensions: string[] }
export interface StoredFile extends FileAttachment {
  projectId: string; ownerId: string; storageKey: string; state: 'UPLOADING' | 'READY' | 'BOUND';
  messageId: string | null; expiresAt: string | null; createdAt: string;
}
type Row = Record<string, unknown>;
function mapFile(row: Row): StoredFile {
  const id = String(row.id);
  return { id, name: String(row.name), size: Number(row.size), mimeType: String(row.mime_type), extension: String(row.extension),
    sha256: String(row.sha256), downloadPath: `/api/ai/files/${id}/download`,
    projectId: String(row.project_id), ownerId: String(row.owner_id), storageKey: String(row.storage_key),
    state: row.state as StoredFile['state'], messageId: row.message_id ? String(row.message_id) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null, createdAt: String(row.created_at) };
}
export function publicFile(file: FileAttachment): FileAttachment {
  const { id, name, size, mimeType, extension, sha256, downloadPath } = file;
  return { id, name, size, mimeType, extension, sha256, downloadPath };
}

export class FileStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS file_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1), max_file_size_mb INTEGER NOT NULL, max_files_per_message INTEGER NOT NULL,
      total_quota_mb INTEGER NOT NULL, allowed_extensions TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS files (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        owner_id TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, name TEXT NOT NULL DEFAULT '', extension TEXT NOT NULL DEFAULT '',
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream', size INTEGER NOT NULL DEFAULT 0, sha256 TEXT NOT NULL DEFAULT '',
        reserved_bytes INTEGER NOT NULL, state TEXT NOT NULL, message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
        upload_key TEXT, created_at TEXT NOT NULL, expires_at TEXT,
        UNIQUE(owner_id, project_id, upload_key));
      CREATE INDEX IF NOT EXISTS idx_files_message ON files(message_id);
      CREATE INDEX IF NOT EXISTS idx_files_expiry ON files(state, expires_at);
      CREATE TABLE IF NOT EXISTS file_deletions (storage_key TEXT PRIMARY KEY, bytes INTEGER NOT NULL, last_error TEXT);
      CREATE TRIGGER IF NOT EXISTS files_cleanup AFTER DELETE ON files BEGIN
        INSERT OR IGNORE INTO file_deletions(storage_key, bytes) VALUES (OLD.storage_key, MAX(OLD.size, OLD.reserved_bytes)); END;
      CREATE TABLE IF NOT EXISTS request_receipts (
        account_id TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        response TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY(account_id, scope, key));`);
    db.prepare('INSERT OR IGNORE INTO file_settings VALUES (1, 50, 5, 5120, ?)').run(JSON.stringify(FILE_FORMATS.map(item => item[0])));
  }
  settings(): FileSettings {
    const row = this.db.prepare('SELECT * FROM file_settings WHERE id = 1').get()!;
    return { maxFileSizeMb: Number(row.max_file_size_mb), maxFilesPerMessage: Number(row.max_files_per_message), totalQuotaMb: Number(row.total_quota_mb), allowedExtensions: JSON.parse(String(row.allowed_extensions)) };
  }
  policy() { const { totalQuotaMb: _quota, ...policy } = this.settings(); return { ...policy, formats: FILE_FORMATS.map(([extension, label, mimeType]) => ({ extension, label, mimeType })) }; }
  usage() {
    const row = this.db.prepare(`SELECT COALESCE(SUM(CASE WHEN state = 'UPLOADING' THEN reserved_bytes ELSE size END), 0) bytes, COUNT(*) count FROM files`).get()!;
    const pending = this.db.prepare('SELECT COALESCE(SUM(bytes), 0) bytes FROM file_deletions').get()!;
    return { bytes: Number(row.bytes) + Number(pending.bytes), files: Number(row.count) };
  }
  updateSettings(input: FileSettings) {
    if (input.maxFileSizeMb > input.totalQuotaMb || this.usage().bytes > input.totalQuotaMb * MEBIBYTE) throw new FileError(409, 'FILE_QUOTA_TOO_SMALL', '存储额度不能低于已占用空间或单文件上限');
    this.db.prepare('UPDATE file_settings SET max_file_size_mb = ?, max_files_per_message = ?, total_quota_mb = ?, allowed_extensions = ? WHERE id = 1')
      .run(input.maxFileSizeMb, input.maxFilesPerMessage, input.totalQuotaMb, JSON.stringify([...new Set(input.allowedExtensions)]));
    return this.settings();
  }
  get(id: string): StoredFile | null { const row = this.db.prepare('SELECT * FROM files WHERE id = ?').get(id); return row ? mapFile(row) : null; }
  reserve(projectId: string, ownerId: string, key?: string): { file: StoredFile; replay: boolean } {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const old = key ? this.db.prepare('SELECT * FROM files WHERE project_id = ? AND owner_id = ? AND upload_key = ?').get(projectId, ownerId, key) : null;
      if (old) {
        const file = mapFile(old);
        if (file.state === 'UPLOADING') throw new FileError(409, 'UPLOAD_IN_PROGRESS', '同一文件正在上传，请稍后重试');
        if (file.expiresAt && file.expiresAt <= new Date().toISOString()) throw new FileError(410, 'FILE_EXPIRED', '临时文件已过期，请重新上传');
        this.db.exec('COMMIT'); return { file, replay: true };
      }
      const settings = this.settings(), reserved = settings.maxFileSizeMb * MEBIBYTE;
      if (this.usage().bytes + reserved > settings.totalQuotaMb * MEBIBYTE) throw new FileError(507, 'FILE_QUOTA_EXCEEDED', '文件存储额度不足，请联系管理员');
      const id = randomUUID(), createdAt = new Date().toISOString(), expiresAt = new Date(Date.now() + 86400000).toISOString();
      this.db.prepare(`INSERT INTO files (id, project_id, owner_id, storage_key, reserved_bytes, state, upload_key, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, 'UPLOADING', ?, ?, ?)`).run(id, projectId, ownerId, id, reserved, key ?? null, createdAt, expiresAt);
      this.db.exec('COMMIT'); return { file: this.get(id)!, replay: false };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  finish(id: string, input: { name: string; extension: string; mimeType: string; size: number; sha256: string }): StoredFile {
    this.db.prepare(`UPDATE files SET name = ?, extension = ?, mime_type = ?, size = ?, sha256 = ?, reserved_bytes = 0, state = 'READY' WHERE id = ? AND state = 'UPLOADING'`)
      .run(input.name, input.extension, input.mimeType, input.size, input.sha256, id);
    return this.get(id)!;
  }
  discard(id: string, ownerId?: string): boolean {
    const file = this.get(id);
    if (!file) return false;
    if (ownerId && file.ownerId !== ownerId) throw new FileError(404, 'FILE_NOT_FOUND', '文件不存在');
    if (file.state === 'BOUND') throw new FileError(409, 'FILE_ALREADY_SENT', '文件已发送，不能单独删除');
    this.db.prepare('DELETE FROM files WHERE id = ?').run(id); return true;
  }
  bind(ids: string[], messageId: string, projectId: string, ownerId: string): FileAttachment[] {
    const settings = this.settings();
    if (ids.length > settings.maxFilesPerMessage || new Set(ids).size !== ids.length) throw new FileError(400, 'INVALID_ATTACHMENTS', `每条消息最多 ${settings.maxFilesPerMessage} 个不重复附件`);
    return ids.map(id => {
      const file = this.get(id);
      if (!file || file.ownerId !== ownerId || file.projectId !== projectId) throw new FileError(404, 'FILE_NOT_FOUND', '附件不存在或不属于当前账号和项目');
      if (file.state !== 'READY') throw new FileError(409, 'FILE_NOT_READY', '附件尚未上传完成或已发送');
      if (!file.expiresAt || file.expiresAt <= new Date().toISOString()) throw new FileError(410, 'FILE_EXPIRED', '附件已过期，请重新上传');
      if (file.size > settings.maxFileSizeMb * MEBIBYTE || !settings.allowedExtensions.includes(file.extension)) throw new FileError(400, 'FILE_POLICY_CHANGED', '附件不符合当前文件设置，请移除后重试');
      this.db.prepare("UPDATE files SET message_id = ?, state = 'BOUND', expires_at = NULL WHERE id = ?").run(messageId, id);
      return publicFile(file);
    });
  }
  forMessage(messageId: string): FileAttachment[] {
    return this.db.prepare("SELECT * FROM files WHERE message_id = ? AND state = 'BOUND' ORDER BY rowid").all(messageId).map(row => publicFile(mapFile(row)));
  }
  ticketId(file: StoredFile): string | null {
    const row = file.messageId ? this.db.prepare('SELECT ticket_id FROM messages WHERE id = ?').get(file.messageId) : null;
    return row ? String(row.ticket_id) : null;
  }
  expire() {
    this.db.prepare("DELETE FROM files WHERE state <> 'BOUND' AND expires_at <= ?").run(new Date().toISOString());
    this.db.prepare('DELETE FROM request_receipts WHERE expires_at <= ?').run(new Date().toISOString());
  }
  pendingDeletions() { return this.db.prepare('SELECT storage_key FROM file_deletions LIMIT 100').all().map(row => String(row.storage_key)); }
  deleted(key: string) { this.db.prepare('DELETE FROM file_deletions WHERE storage_key = ?').run(key); }
  deletionFailed(key: string, error: string) { this.db.prepare('UPDATE file_deletions SET last_error = ? WHERE storage_key = ?').run(error.slice(0, 500), key); }
  replay<T>(accountId: string, scope: string, key: string | undefined, input: unknown): T | undefined {
    if (!key) return undefined;
    const row = this.db.prepare('SELECT * FROM request_receipts WHERE account_id = ? AND scope = ? AND key = ? AND expires_at > ?').get(accountId, scope, key, new Date().toISOString());
    if (!row) return undefined;
    if (row.fingerprint !== this.fingerprint(input)) throw new FileError(409, 'IDEMPOTENCY_CONFLICT', '同一个 Idempotency-Key 不能提交不同内容');
    return JSON.parse(String(row.response)) as T;
  }
  remember(accountId: string, scope: string, key: string | undefined, input: unknown, response: unknown) {
    if (key) this.db.prepare('INSERT OR REPLACE INTO request_receipts VALUES (?, ?, ?, ?, ?, ?)')
      .run(accountId, scope, key, this.fingerprint(input), JSON.stringify(response), new Date(Date.now() + 86400000).toISOString());
  }
  private fingerprint(input: unknown) { return createHash('sha256').update(JSON.stringify(input)).digest('hex'); }
}
