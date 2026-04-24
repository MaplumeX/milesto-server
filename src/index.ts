import { createServer } from 'http'
import { loadConfig } from './config.js'
import { createAuthenticator } from './auth.js'
import { initDb, getEntityCount } from './db.js'
import { createSyncServer } from './server.js'

async function main() {
  const config = loadConfig()
  const authenticator = createAuthenticator(config)
  const db = await initDb(config)

  const httpServer = createServer(async (req, res) => {
    if (req.url === '/health') {
      try {
        const count = await getEntityCount(db)
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok', entities: count }))
      } catch (err) {
        console.error('Health check failed:', err)
        res.writeHead(500, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'error', message: 'Database unavailable' }))
      }
      return
    }

    res.writeHead(404)
    res.end('Not found')
  })

  const syncServer = createSyncServer(httpServer, config, authenticator, db)

  httpServer.listen(config.PORT, () => {
    console.log(`Milesto sync server running on port ${config.PORT}`)
    console.log(`Database: ${config.DATABASE_URL.replace(/:\/\/[^:]+:[^@]+@/, '://***@')}`)
    console.log(`WebSocket endpoint: ws://localhost:${config.PORT}/sync`)
  })

  async function shutdown() {
    console.log('\nShutting down...')
    syncServer.close()
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve())
    })
    await db.end()
    process.exit(0)
  }

  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err) => {
  console.error('Failed to start server:', err)
  process.exit(1)
})
