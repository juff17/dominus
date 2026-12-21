import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { type Env, joinPath } from './contract.ts'
import { realpath } from './pypath.ts'

function envFile(env: Env = process.env): string {
  return env.DOMINUS_ENV_FILE || joinPath(env.XDG_CONFIG_HOME || joinPath(env.HOME || homedir(), '.config'), 'dominus/.env')
}

export function envFiles(env: Env = process.env): string[] {
  const current = joinPath(env.HOME || homedir(), '.local/share/dominus/current')
  const isCheckout = existsSync(joinPath(current, '.git'))
  return [envFile(env), ...(isCheckout ? [joinPath(realpath(current), '.env')] : [])]
}
