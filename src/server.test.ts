import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { createServer } from 'http'
import WebSocket from 'ws'
import pg from 'pg'
import { hkdfSync } from 'node:crypto'

import { SYNC_WEBSOCKET_PATH, createSyncServer } from './server.js'
import { createAuthenticator } from './auth.js'
import { initDb } from './db.js'
import type { Config } from './config.js'

const TEST_DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/milesto_test'

const TEST_CONFIG: Config = {
  PORT: 0, // let OS assign a free port
  DATABASE_URL: TEST_DATABASE_URL,
  AUTH_TOKEN: 'test-secret-token',
  LOG_LEVEL: 'error',
  HEARTBEAT_INTERVAL_MS: 30000,
  HEARTBEAT_TIMEOUT_MS: 60000,
}

const DERIVED_TOKEN = Buffer.from(
  hkdfSync('sha256', TEST_CONFIG.AUTH_TOKEN, '', 'milesto-auth', 32)
).toString('base64')

function makeConfig(): Config {
  return { ...TEST_CONFIG }
}

function waitForMessage(ws: WebSocket, timeout = 1000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('waitForMessage timeout')), timeout)
    const handler = (data: WebSocket.RawData) => {
      clearTimeout(timer)
      ws.off('message', handler)
      resolve(JSON.parse(data.toString()))
    }
    ws.on('message', handler)
  })
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
  })
}

describe('sync server integration', () => {
  let db: pg.Pool
  let httpServer: ReturnType<typeof createServer>
  let syncServer: ReturnType<typeof createSyncServer>
  let wsUrl: string
  let wsRootUrl: string

  beforeEach(async () => {
    const config = makeConfig()
    db = await initDb(config)
    // Clean test data
    await db.query('TRUNCATE TABLE entities, sync_meta RESTART IDENTITY CASCADE')
    const authenticator = createAuthenticator(config)
    httpServer = createServer()
    syncServer = createSyncServer(httpServer, config, authenticator, db)

    await new Promise<void>((resolve) => {
      httpServer.listen(0, () => {
        const addr = httpServer.address()
        if (addr && typeof addr === 'object') {
          wsRootUrl = `ws://127.0.0.1:${addr.port}`
          wsUrl = `${wsRootUrl}${SYNC_WEBSOCKET_PATH}`
        }
        resolve()
      })
    })
  })

  afterEach(async () => {
    syncServer?.close()
    httpServer?.close()
    await db?.end()
  })

  it('authenticates with valid token', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))

    const msg = await waitForMessage(ws) as { type: string; success: boolean }
    expect(msg.type).toBe('auth_result')
    expect(msg.success).toBe(true)

    ws.close()
  })

  it('rejects WebSocket connections outside /sync', async () => {
    await expect(connect(wsRootUrl)).rejects.toThrow()
  })

  it('rejects invalid token', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: 'wrong-token' }))

    const msg = await waitForMessage(ws) as { type: string; success: boolean; error?: string }
    expect(msg.type).toBe('auth_result')
    expect(msg.success).toBe(false)
    expect(msg.error).toContain('Invalid')

    ws.close()
  })

  it('rejects push before authentication', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 't1',
      updatedAt: '2024-01-01T00:00:00Z',
      payload: 'encrypted',
    }))

    const msg = await waitForMessage(ws) as { type: string; success: boolean; error?: string }
    expect(msg.type).toBe('auth_result')
    expect(msg.success).toBe(false)

    ws.close()
  })

  it('broadcasts pushed entity to other authenticated clients', async () => {
    const ws1 = await connect(wsUrl)
    const ws2 = await connect(wsUrl)

    // Collect all messages on ws2
    const ws2Messages: unknown[] = []
    ws2.on('message', (data) => {
      ws2Messages.push(JSON.parse(data.toString()))
    })

    // Auth both
    ws1.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    ws2.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))

    const r1 = await waitForMessage(ws1) as { type: string; success: boolean }
    expect(r1.success).toBe(true)

    // Wait for ws2 auth result to arrive at the collector
    await new Promise<void>((r) => setTimeout(r, 50))
    expect(ws2Messages.some((m: unknown) => (m as { type: string }).type === 'auth_result')).toBe(true)

    ws1.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-1',
      updatedAt: '2024-01-15T10:00:00Z',
      payload: 'encrypted-payload',
    }))

    // Wait for broadcast to reach ws2
    await new Promise<void>((r) => setTimeout(r, 200))

    const broadcast = ws2Messages.find((m: unknown) => (m as { type: string }).type === 'broadcast') as { type: string; entityType: string; entityId: string; payload: string } | undefined
    expect(broadcast).toBeDefined()
    expect(broadcast!.entityType).toBe('task')
    expect(broadcast!.entityId).toBe('task-1')
    expect(broadcast!.payload).toBe('encrypted-payload')

    // ws1 should NOT receive its own broadcast
    const ws1Messages: unknown[] = []
    ws1.on('message', (data) => {
      ws1Messages.push(JSON.parse(data.toString()))
    })
    await new Promise<void>((r) => setTimeout(r, 200))
    expect(ws1Messages.some((m: unknown) => (m as { type: string }).type === 'broadcast')).toBe(false)

    ws1.close()
    ws2.close()
  })

  it('fetches entities with pagination', async () => {
    // Insert 5 entities directly into DB
    for (let i = 0; i < 5; i++) {
      await db.query(
        `INSERT INTO entities (entity_type, entity_id, updated_at, deleted_at, payload)
         VALUES ($1, $2, $3, $4, $5)`,
        ['task', `task-${i}`, `2024-01-0${i + 1}T00:00:00Z`, null, `payload-${i}`]
      )
    }

    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    const authRes = await waitForMessage(ws) as { type: string; success: boolean }
    expect(authRes.success).toBe(true)

    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 2, offset: 0 }))
    const page1 = await waitForMessage(ws) as { type: string; entities: unknown[]; hasMore: boolean }
    expect(page1.type).toBe('fetch_result')
    expect(page1.entities).toHaveLength(2)
    expect(page1.hasMore).toBe(true)

    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 2, offset: 2 }))
    const page2 = await waitForMessage(ws) as { type: string; entities: unknown[]; hasMore: boolean }
    expect(page2.entities).toHaveLength(2)
    expect(page2.hasMore).toBe(true)

    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 2, offset: 4 }))
    const page3 = await waitForMessage(ws) as { type: string; entities: unknown[]; hasMore: boolean }
    expect(page3.entities).toHaveLength(1)
    expect(page3.hasMore).toBe(false)

    ws.close()
  })

  it('fetches only entities newer than since timestamp', async () => {
    await db.query(
      `INSERT INTO entities (entity_type, entity_id, updated_at, deleted_at, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      ['task', 'old-task', '2024-01-01T00:00:00Z', null, 'old']
    )
    await db.query(
      `INSERT INTO entities (entity_type, entity_id, updated_at, deleted_at, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      ['task', 'new-task', '2024-01-03T00:00:00Z', null, 'new']
    )

    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws)

    ws.send(JSON.stringify({ type: 'fetch', since: '2024-01-02T00:00:00Z', limit: 10, offset: 0 }))
    const result = await waitForMessage(ws) as { type: string; entities: Array<{ entityId: string }>; hasMore: boolean }
    expect(result.entities).toHaveLength(1)
    expect(result.entities[0].entityId).toBe('new-task')

    ws.close()
  })

  it('applies LWW: newer update overwrites older', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws)

    // Push older entity
    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-lww',
      updatedAt: '2024-01-01T00:00:00Z',
      payload: 'first',
    }))

    // Push newer entity
    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-lww',
      updatedAt: '2024-01-02T00:00:00Z',
      payload: 'second',
    }))

    // Fetch and verify latest
    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 10, offset: 0 }))
    const result = await waitForMessage(ws) as { type: string; entities: Array<{ payload: string }>; hasMore: boolean }
    expect(result.entities).toHaveLength(1)
    expect(result.entities[0].payload).toBe('second')

    ws.close()
  })

  it('ignores older update when newer exists (LWW)', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws)

    // Push newer first
    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-lww2',
      updatedAt: '2024-01-02T00:00:00Z',
      payload: 'newer',
    }))

    // Try to push older
    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-lww2',
      updatedAt: '2024-01-01T00:00:00Z',
      payload: 'older',
    }))

    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 10, offset: 0 }))
    const result = await waitForMessage(ws) as { type: string; entities: Array<{ payload: string }>; hasMore: boolean }
    expect(result.entities).toHaveLength(1)
    expect(result.entities[0].payload).toBe('newer')

    ws.close()
  })

  it('handles soft delete via push with deleted_at', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws)

    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-del',
      updatedAt: '2024-01-01T00:00:00Z',
      payload: 'alive',
    }))

    ws.send(JSON.stringify({
      type: 'push',
      entityType: 'task',
      entityId: 'task-del',
      updatedAt: '2024-01-02T00:00:00Z',
      deletedAt: '2024-01-02T00:00:00Z',
      payload: 'deleted',
    }))

    ws.send(JSON.stringify({ type: 'fetch', since: undefined, limit: 10, offset: 0 }))
    const result = await waitForMessage(ws) as { type: string; entities: Array<{ deletedAt: string | null }>; hasMore: boolean }
    expect(result.entities).toHaveLength(1)
    expect(result.entities[0].deletedAt).toBe('2024-01-02T00:00:00Z')

    ws.close()
  })

  it('responds to ping with pong', async () => {
    const ws = await connect(wsUrl)
    ws.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws)

    ws.send(JSON.stringify({ type: 'ping' }))
    const msg = await waitForMessage(ws) as { type: string }
    expect(msg.type).toBe('pong')

    ws.close()
  })

  it('tracks client counts', async () => {
    expect(syncServer.getClientCount()).toBe(0)
    expect(syncServer.getAuthenticatedCount()).toBe(0)

    const ws1 = await connect(wsUrl)
    expect(syncServer.getClientCount()).toBe(1)
    expect(syncServer.getAuthenticatedCount()).toBe(0)

    ws1.send(JSON.stringify({ type: 'auth', token: DERIVED_TOKEN }))
    await waitForMessage(ws1)
    expect(syncServer.getAuthenticatedCount()).toBe(1)

    const ws2 = await connect(wsUrl)
    expect(syncServer.getClientCount()).toBe(2)

    ws1.close()
    ws2.close()

    // Give a moment for close handlers to run
    await new Promise((r) => setTimeout(r, 50))
    expect(syncServer.getClientCount()).toBe(0)
    expect(syncServer.getAuthenticatedCount()).toBe(0)
  })
})
