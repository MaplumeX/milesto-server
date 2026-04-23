import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import type { Config } from './config.js'
import type { SyncEntity } from './types.js'

export function initDb(config: Config): Database.Database {
  mkdirSync(config.DATA_DIR, { recursive: true })
  const dbPath = `${config.DATA_DIR}/sync.db`
  const db = new Database(dbPath)

  db.pragma('journal_mode = WAL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')

  migrate(db)
  return db
}

function migrate(db: Database.Database) {
  const userVersion = db.pragma('user_version', { simple: true }) as number

  if (userVersion < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS entities (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        payload TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      );

      CREATE INDEX IF NOT EXISTS idx_entities_updated_at ON entities(updated_at);
      CREATE INDEX IF NOT EXISTS idx_entities_deleted_at ON entities(deleted_at) WHERE deleted_at IS NOT NULL;

      CREATE TABLE IF NOT EXISTS sync_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      INSERT OR IGNORE INTO sync_meta (key, value) VALUES ('schema_version', '1');
    `)
    db.pragma('user_version = 1')
  }
}

export function upsertEntity(db: Database.Database, entity: SyncEntity): boolean {
  const existing = db
    .prepare(
      'SELECT updated_at FROM entities WHERE entity_type = ? AND entity_id = ?'
    )
    .get(entity.entityType, entity.entityId) as { updated_at: string } | undefined

  if (existing && existing.updated_at >= entity.updatedAt) {
    return false
  }

  db.prepare(
    `INSERT INTO entities (entity_type, entity_id, updated_at, deleted_at, payload)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(entity_type, entity_id) DO UPDATE SET
       updated_at = excluded.updated_at,
       deleted_at = excluded.deleted_at,
       payload = excluded.payload`
  ).run(
    entity.entityType,
    entity.entityId,
    entity.updatedAt,
    entity.deletedAt,
    entity.payload
  )

  return true
}

export function fetchEntities(
  db: Database.Database,
  options: { since?: string; limit: number; offset: number }
): { entities: SyncEntity[]; hasMore: boolean } {
  let rows: Array<{
    entity_type: string
    entity_id: string
    updated_at: string
    deleted_at: string | null
    payload: string
  }>

  if (options.since) {
    rows = db
      .prepare(
        `SELECT entity_type, entity_id, updated_at, deleted_at, payload
         FROM entities
         WHERE updated_at > ?
         ORDER BY updated_at ASC
         LIMIT ? OFFSET ?`
      )
      .all(options.since, options.limit + 1, options.offset) as typeof rows
  } else {
    rows = db
      .prepare(
        `SELECT entity_type, entity_id, updated_at, deleted_at, payload
         FROM entities
         ORDER BY updated_at ASC
         LIMIT ? OFFSET ?`
      )
      .all(options.limit + 1, options.offset) as typeof rows
  }

  const hasMore = rows.length > options.limit
  const trimmed = hasMore ? rows.slice(0, options.limit) : rows

  return {
    entities: trimmed.map((r) => ({
      entityType: r.entity_type,
      entityId: r.entity_id,
      updatedAt: r.updated_at,
      deletedAt: r.deleted_at,
      payload: r.payload,
    })),
    hasMore,
  }
}

export function getEntityCount(db: Database.Database): number {
  const row = db.prepare('SELECT COUNT(*) as count FROM entities').get() as {
    count: number
  }
  return row.count
}
