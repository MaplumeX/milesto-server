import { z } from 'zod'

const ConfigSchema = z.object({
  PORT: z.string().default('8787').transform(Number),
  DATABASE_URL: z.string().min(1),
  AUTH_TOKEN: z.string().min(1),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  HEARTBEAT_INTERVAL_MS: z.string().default('30000').transform(Number),
  HEARTBEAT_TIMEOUT_MS: z.string().default('60000').transform(Number),
})

export type Config = z.infer<typeof ConfigSchema>

export function loadConfig(): Config {
  const raw = {
    PORT: process.env.PORT,
    DATABASE_URL: process.env.DATABASE_URL,
    AUTH_TOKEN: process.env.AUTH_TOKEN,
    LOG_LEVEL: process.env.LOG_LEVEL,
    HEARTBEAT_INTERVAL_MS: process.env.HEARTBEAT_INTERVAL_MS,
    HEARTBEAT_TIMEOUT_MS: process.env.HEARTBEAT_TIMEOUT_MS,
  }

  const parsed = ConfigSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Config validation failed: ${issues}`)
  }

  return parsed.data
}
