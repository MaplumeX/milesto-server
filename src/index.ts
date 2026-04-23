import { createServer } from 'http'
import { loadConfig } from './config.js'
import { createAuthenticator } from './auth.js'
import { initDb, getEntityCount } from './db.js'
import { createSyncServer } from './server.js'

const config = loadConfig()
const authenticator = createAuthenticator(config)
const db = initDb(config)

const httpServer = createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ status: 'ok', entities: getEntityCount(db) }))
    return
  }

  res.writeHead(404)
  res.end('Not found')
})

const syncServer = createSyncServer(httpServer, config, authenticator, db)

httpServer.listen(config.PORT, () => {
  console.log(`Milesto sync server running on port ${config.PORT}`)
  console.log(`Data directory: ${config.DATA_DIR}`)
  console.log(`WebSocket endpoint: ws://localhost:${config.PORT}`)
})

function shutdown() {
  console.log('\nShutting down...')
  syncServer.close()
  httpServer.close()
  db.close()
  process.exit(0)
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
