import { readFileSync } from 'node:fs'
import { file } from './contract.ts'
import { errCode, logger, warnOnce } from './log.ts'

const log = logger('client')

export function authHeader(path = file('apiToken')): Record<string, string> {
  let token = ''
  try {
    token = readFileSync(path, 'utf8').trim()
  } catch (err) {
    if (errCode(err) !== 'ENOENT') warnOnce(log, 'token unreadable', err, { path })
  }
  return token ? { authorization: `Bearer ${token}` } : {}
}
