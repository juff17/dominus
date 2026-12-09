import { homedir } from 'node:os'
import { type Env, joinPath } from './contract.ts'
import { realpath } from './pypath.ts'

export function envFile(env: Env = process.env): string {
  if (env.DOMINUS_ENV_FILE) return env.DOMINUS_ENV_FILE
  return joinPath(realpath(joinPath(env.HOME || homedir(), '.local/share/dominus')), '.env')
}
