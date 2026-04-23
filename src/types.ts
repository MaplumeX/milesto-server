export interface SyncEntity {
  entityType: string
  entityId: string
  updatedAt: string
  deletedAt: string | null
  payload: string
}

export interface ClientMessage {
  type: 'auth' | 'push' | 'fetch' | 'ping'
  token?: string
  entityType?: string
  entityId?: string
  updatedAt?: string
  deletedAt?: string | null
  payload?: string
  since?: string
  limit?: number
  offset?: number
}

export interface ServerMessage {
  type: 'auth_result' | 'broadcast' | 'fetch_result' | 'pong' | 'error'
  success?: boolean
  error?: string
  entityType?: string
  entityId?: string
  updatedAt?: string
  deletedAt?: string | null
  payload?: string
  entities?: SyncEntity[]
  hasMore?: boolean
}
