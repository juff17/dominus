// Where the install's .env is, as Tickets reads it (backend/settings/env.ts).
// The approval guard keeps agents off it, since it holds the hub's Jira token.
// Nothing here reads the file.

import { homedir } from 'node:os'
import { type Env, joinPath } from './contract.ts'
import { realpath } from './pypath.ts'

// The install root is ~/.local/share/dominus, the link install makes to the
// checkout, at that path whatever XDG_DATA_HOME says, as hooks.json names it.
export function envFile(env: Env = process.env): string {
  if (env.DOMINUS_ENV_FILE) return env.DOMINUS_ENV_FILE
  return joinPath(realpath(joinPath(env.HOME || homedir(), '.local/share/dominus')), '.env')
}
