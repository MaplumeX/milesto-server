# Milesto Sync Server

Self-hosted real-time sync server for [Milesto](https://github.com/maplume/milesto) task manager.

## Quick Start

### Docker Compose (Recommended)

```bash
# 1. Copy example env and edit
cp .env.example .env
# Edit .env and set AUTH_TOKEN

# 2. Start
docker compose up -d

# 3. Check status
docker compose ps
docker compose logs -f
```

### Docker

```bash
docker run -d \
  -p 8787:8787 \
  -e DATABASE_URL=postgresql://postgres:postgres@localhost:5432/milesto \
  -e AUTH_TOKEN=your-secure-token-here \
  --name milesto-server \
  maplume/milesto-server
```

### Manual

```bash
npm ci
npm run build
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/milesto AUTH_TOKEN=your-secure-token-here npm start
```

## Configuration

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8787` | HTTP/WebSocket port |
| `DATABASE_URL` | — | **Required.** PostgreSQL connection string |
| `AUTH_TOKEN` | — | **Required.** Authentication token |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` |

## WebSocket Protocol

Connect to `ws://host:port/sync`, then send messages:

### Client → Server

```json
// Authentication
{ "type": "auth", "token": "your-token" }

// Push entity update
{ "type": "push", "entityType": "task", "entityId": "uuid", "updatedAt": "2026-04-23T10:00:00Z", "deletedAt": null, "payload": "encrypted-json" }

// Fetch entities (incremental sync)
{ "type": "fetch", "since": "2026-04-23T10:00:00Z", "limit": 500, "offset": 0 }

// Ping (keepalive)
{ "type": "ping" }
```

### Server → Client

```json
// Auth result
{ "type": "auth_result", "success": true }

// Broadcast from other device
{ "type": "broadcast", "entityType": "task", "entityId": "uuid", "updatedAt": "2026-04-23T10:00:00Z", "deletedAt": null, "payload": "encrypted-json" }

// Fetch result
{ "type": "fetch_result", "entities": [...], "hasMore": false }

// Pong
{ "type": "pong" }
```

## Sync Schema Sharing

To sync shared schemas from the client repository:

```bash
./sync-schemas.sh /path/to/milesto-repo
```

## Architecture

- **WebSocket** for real-time bidirectional communication
- **PostgreSQL** for entity snapshot storage
- **LWW (Last-Write-Wins)** conflict resolution based on `updated_at`
- **E2EE** — server stores encrypted payloads only; metadata is plaintext for routing
