// The Authorization header every client of dominusd's API sends: the token
// dominusd wrote to api.token as it started (daemon/auth.ts). Read for each
// call, so a client that outlives a restart goes on with the new one. With
// no file there is no header, and dominusd answers 401.

import { readFileSync } from 'node:fs'
import { file } from './contract.ts'
import { errCode, logger, warnOnce } from './log.ts'

const log = logger('client')

export function authHeader(path = file('apiToken')): Record<string, string> {
  let token = ''
  try {
    token = readFileSync(path, 'utf8').trim()
  } catch (err) {
    // Only where it is and why: never the token.
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'token unreadable', err, { path })
  }
  return token ? { authorization: `Bearer ${token}` } : {}
}
