// Where the install's .env is, as Tickets reads it (ghostty/settings/env.ts).
// The approval guard keeps agents off it, since it holds the hub's Jira token.
// Nothing here reads the file.

import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { type Env, joinPath } from './contract.ts'
import { realpath } from './pypath.ts'

// The install root is the folder above the real ghostty folder, which
// ~/.config/ghostty's links lead to.
export function envFile(env: Env = process.env): string {
  if (env.DOMINUS_ENV_FILE) return env.DOMINUS_ENV_FILE
  const config = env.XDG_CONFIG_HOME || joinPath(env.HOME || homedir(), '.config')
  const conf = realpath(joinPath(joinPath(config, 'ghostty'), 'config.ghostty'))
  return joinPath(dirname(dirname(conf)), '.env')
}
