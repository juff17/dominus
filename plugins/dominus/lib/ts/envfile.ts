import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { type Env, joinPath } from './contract.ts'
import { realpath } from './pypath.ts'

export function envFile(env: Env = process.env): string {
  if (env.DOMINUS_ENV_FILE) return env.DOMINUS_ENV_FILE
  const home = env.HOME || homedir()
  const installed = joinPath(home, '.local/share/dominus')
  const current = joinPath(installed, 'current')
  const root = realpath(existsSync(current) ? current : installed)
  if (existsSync(joinPath(root, '.git')) || !existsSync(current)) return joinPath(root, '.env')
  return joinPath(env.XDG_CONFIG_HOME || joinPath(home, '.config'), 'dominus/.env')
}
