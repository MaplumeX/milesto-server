import type { Config } from './config.js'

export function createAuthenticator(config: Config) {
  return {
    verify(token: string): boolean {
      return token === config.AUTH_TOKEN
    },
  }
}

export type Authenticator = ReturnType<typeof createAuthenticator>
