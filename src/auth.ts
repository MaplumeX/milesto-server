import { hkdfSync } from 'node:crypto'
import type { Config } from './config.js'

const AUTH_INFO = 'milesto-auth'
const KEY_LENGTH = 32

export function createAuthenticator(config: Config) {
  const expectedToken = Buffer.from(
    hkdfSync('sha256', config.AUTH_TOKEN, '', AUTH_INFO, KEY_LENGTH)
  ).toString('base64')

  return {
    verify(token: string): boolean {
      return token === expectedToken
    },
  }
}

export type Authenticator = ReturnType<typeof createAuthenticator>
