import pg from 'pg'
import type { Config } from './config.js'
import type { SyncEntity } from './types.js'

const { Pool } = pg

export type DbPool = pg.Pool

export async function initDb(config: Config): Promise<DbPool> {
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
  })

  await migrate(pool)
  return pool
}

async function migrate(pool: DbPool) {
  await pool.query(`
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

    INSERT INTO sync_meta (key, value) VALUES ('schema_version', '1')
    ON CONFLICT (key) DO NOTHING;
  `)
}

export async function upsertEntity(pool: DbPool, entity: SyncEntity): Promise<boolean> {
  // Use ON CONFLICT with WHERE clause for atomic LWW resolution
  const result = await pool.query<{ updated_at: string }>(
    `INSERT INTO entities (entity_type, entity_id, updated_at, deleted_at, payload)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (entity_type, entity_id) DO UPDATE SET
       updated_at = EXCLUDED.updated_at,
       deleted_at = EXCLUDED.deleted_at,
       payload = EXCLUDED.payload
     WHERE entities.updated_at < EXCLUDED.updated_at
     RETURNING updated_at`,
    [entity.entityType, entity.entityId, entity.updatedAt, entity.deletedAt, entity.payload]
  )

  // If no row was returned, the conflict resolution either:
  // - inserted a new row (RETURNING gives the new row)
  // - or skipped the update because existing.updated_at >= entity.updatedAt
  // For INSERT without conflict, RETURNING returns the inserted row.
  // For UPDATE that matched the WHERE, RETURNING returns the updated row.
  // For UPDATE that didn't match the WHERE, RETURNING returns nothing.
  const applied = result.rows.length > 0
  return applied
}

export async function fetchEntities(
  pool: DbPool,
  options: { since?: string; limit: number; offset: number }
): Promise<{ entities: SyncEntity[]; hasMore: boolean }> {
  let rows: Array<{
    entity_type: string
    entity_id: string
    updated_at: string
    deleted_at: string | null
    payload: string
  }>

  if (options.since) {
    const result = await pool.query<typeof rows[number]>(
      `SELECT entity_type, entity_id, updated_at, deleted_at, payload
       FROM entities
       WHERE updated_at > $1
       ORDER BY updated_at ASC
       LIMIT $2 OFFSET $3`,
      [options.since, options.limit + 1, options.offset]
    )
    rows = result.rows
  } else {
    const result = await pool.query<typeof rows[number]>(
      `SELECT entity_type, entity_id, updated_at, deleted_at, payload
       FROM entities
       ORDER BY updated_at ASC
       LIMIT $1 OFFSET $2`,
      [options.limit + 1, options.offset]
    )
    rows = result.rows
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

export async function getEntityCount(pool: DbPool): Promise<number> {
  const result = await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM entities')
  return Number(result.rows[0].count)
}
