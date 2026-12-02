import type { DatabaseSync } from 'node:sqlite';

// Upgrade databases created before V1 cleanup. New databases never create these fields.
export function removeRetiredColumns(db: DatabaseSync): void {
  const retired = [
    ['projects', 'code'],
    ['accounts', 'openim_user_id'],
    ['tickets', 'openim_group_id'],
    ['messages', 'openim_message_id'],
  ] as const;
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const plans = retired.flatMap(([table, column]) => {
    const columns = db.prepare(`PRAGMA table_info(${quote(table)})`).all() as Array<{ name: string }>;
    if (!columns.some(item => item.name === column)) return [];
    const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) as { sql: string };
    const definition = new RegExp(`\\b${column}\\s+TEXT(?:\\s+NOT NULL)?(?:\\s+UNIQUE)?\\s*,\\s*`, 'i');
    const cleaned = sql.replace(definition, '');
    if (cleaned === sql) throw new Error(`无法安全迁移旧字段 ${table}.${column}`);
    const temporary = `v1_cleanup_${table}`;
    const create = cleaned.replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:"[^"]+"|\w+)/i, `CREATE TABLE ${quote(temporary)}`);
    const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND type IN ('index', 'trigger') AND sql IS NOT NULL").all(table) as Array<{ sql: string }>;
    return [{ table, temporary, create, columns: columns.filter(item => item.name !== column).map(item => quote(item.name)).join(', '),
      indexes: indexes.filter(item => !new RegExp(`\\b${column}\\b`, 'i').test(item.sql)).map(item => item.sql) }];
  });
  if (!plans.length) return;

  // SQLite cannot drop UNIQUE columns directly. Rebuild inside one transaction;
  // retain rowids so messages sharing a timestamp keep their original order.
  db.exec('PRAGMA foreign_keys = OFF');
  let started = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    started = true;
    for (const plan of plans) {
      db.exec(plan.create);
      db.exec(`INSERT INTO ${quote(plan.temporary)} (rowid, ${plan.columns}) SELECT rowid, ${plan.columns} FROM ${quote(plan.table)}`);
      db.exec(`DROP TABLE ${quote(plan.table)}`);
      db.exec(`ALTER TABLE ${quote(plan.temporary)} RENAME TO ${quote(plan.table)}`);
      for (const index of plan.indexes) db.exec(index);
    }
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('旧数据库迁移未通过外键检查');
    db.exec('COMMIT');
  } catch (error) {
    if (started) db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}
