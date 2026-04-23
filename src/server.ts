import { WebSocketServer, type WebSocket, type RawData } from 'ws'
import type { Server } from 'http'
import type { Config } from './config.js'
import type { Authenticator } from './auth.js'
import type { Database } from 'better-sqlite3'
import type { ClientMessage, ServerMessage, SyncEntity } from './types.js'
import { upsertEntity, fetchEntities } from './db.js'

interface ClientConnection {
  ws: WebSocket
  id: string
  authenticated: boolean
  lastPongAt: number
}

const CLIENT_MESSAGE_SCHEMA = {
  auth: (msg: ClientMessage) =>
    typeof msg.token === 'string' && msg.token.length > 0,
  push: (msg: ClientMessage) =>
    typeof msg.entityType === 'string' &&
    typeof msg.entityId === 'string' &&
    typeof msg.updatedAt === 'string' &&
    typeof msg.payload === 'string',
  fetch: (msg: ClientMessage) =>
    (msg.since === undefined || typeof msg.since === 'string') &&
    (msg.limit === undefined || typeof msg.limit === 'number') &&
    (msg.offset === undefined || typeof msg.offset === 'number'),
  ping: () => true,
}

function parseMessage(data: RawData): ClientMessage | null {
  try {
    const text = data.toString()
    const parsed = JSON.parse(text) as ClientMessage
    if (!parsed || typeof parsed.type !== 'string') return null
    const validator = CLIENT_MESSAGE_SCHEMA[parsed.type as keyof typeof CLIENT_MESSAGE_SCHEMA]
    if (!validator || !validator(parsed)) return null
    return parsed
  } catch {
    return null
  }
}

function send(ws: WebSocket, message: ServerMessage) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(message))
  }
}

export function createSyncServer(
  httpServer: Server,
  config: Config,
  authenticator: Authenticator,
  db: Database
) {
  const wss = new WebSocketServer({ server: httpServer })
  const clients = new Map<WebSocket, ClientConnection>()

  const heartbeatInterval = setInterval(() => {
    const now = Date.now()
    for (const [ws, client] of clients) {
      if (now - client.lastPongAt > config.HEARTBEAT_TIMEOUT_MS) {
        ws.terminate()
        clients.delete(ws)
        continue
      }
      ws.ping()
    }
  }, config.HEARTBEAT_INTERVAL_MS)

  wss.on('connection', (ws) => {
    const clientId = generateClientId()
    const client: ClientConnection = {
      ws,
      id: clientId,
      authenticated: false,
      lastPongAt: Date.now(),
    }
    clients.set(ws, client)

    ws.on('message', (data) => {
      const message = parseMessage(data)
      if (!message) {
        send(ws, { type: 'auth_result', success: false, error: 'Invalid message format' })
        return
      }

      switch (message.type) {
        case 'auth':
          handleAuth(client, message, authenticator)
          break
        case 'push':
          handlePush(client, message, db, clients)
          break
        case 'fetch':
          handleFetch(client, message, db)
          break
        case 'ping':
          client.lastPongAt = Date.now()
          send(ws, { type: 'pong' })
          break
      }
    })

    ws.on('pong', () => {
      client.lastPongAt = Date.now()
    })

    ws.on('close', () => {
      clients.delete(ws)
    })

    ws.on('error', (err) => {
      console.error(`WebSocket error for client ${clientId}:`, err.message)
      clients.delete(ws)
    })
  })

  return {
    close() {
      clearInterval(heartbeatInterval)
      wss.close()
    },
    getClientCount() {
      return clients.size
    },
    getAuthenticatedCount() {
      let count = 0
      for (const client of clients.values()) {
        if (client.authenticated) count++
      }
      return count
    },
  }
}

function handleAuth(
  client: ClientConnection,
  message: ClientMessage,
  authenticator: Authenticator
) {
  if (!message.token) {
    send(client.ws, { type: 'auth_result', success: false, error: 'Token required' })
    return
  }

  const valid = authenticator.verify(message.token)
  client.authenticated = valid

  if (!valid) {
    send(client.ws, { type: 'auth_result', success: false, error: 'Invalid token' })
    return
  }

  send(client.ws, { type: 'auth_result', success: true })
}

function handlePush(
  client: ClientConnection,
  message: ClientMessage,
  db: Database,
  clients: Map<WebSocket, ClientConnection>
) {
  if (!client.authenticated) {
    send(client.ws, { type: 'auth_result', success: false, error: 'Not authenticated' })
    return
  }

  if (!message.entityType || !message.entityId || !message.updatedAt || !message.payload) {
    send(client.ws, { type: 'auth_result', success: false, error: 'Invalid push message' })
    return
  }

  const entity: SyncEntity = {
    entityType: message.entityType,
    entityId: message.entityId,
    updatedAt: message.updatedAt,
    deletedAt: message.deletedAt ?? null,
    payload: message.payload,
  }

  const applied = upsertEntity(db, entity)

  if (applied) {
    // Broadcast to all other authenticated clients
    const broadcastMsg: ServerMessage = {
      type: 'broadcast',
      entityType: entity.entityType,
      entityId: entity.entityId,
      updatedAt: entity.updatedAt,
      deletedAt: entity.deletedAt,
      payload: entity.payload,
    }

    for (const [ws, otherClient] of clients) {
      if (ws !== client.ws && otherClient.authenticated) {
        send(ws, broadcastMsg)
      }
    }
  }
}

function handleFetch(
  client: ClientConnection,
  message: ClientMessage,
  db: Database
) {
  if (!client.authenticated) {
    send(client.ws, { type: 'auth_result', success: false, error: 'Not authenticated' })
    return
  }

  const limit = Math.min(message.limit ?? 500, 1000)
  const offset = message.offset ?? 0

  const result = fetchEntities(db, {
    since: message.since,
    limit,
    offset,
  })

  send(client.ws, {
    type: 'fetch_result',
    entities: result.entities,
    hasMore: result.hasMore,
  })
}

function generateClientId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
