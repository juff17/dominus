import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const real = fs.readFileSync
fs.readFileSync = (path, ...rest) => {
  const p = String(path)
  if (p === '/proc/sys/kernel/apparmor_restrict_unprivileged_userns') return process.env.FAKE_APPARMOR ?? '1'
  if (p === '/sys/module/apparmor/parameters/enabled') return process.env.FAKE_APPARMOR === '0' ? 'N' : 'Y'
  if (p.startsWith('/etc/apparmor.d/') || p.startsWith('/etc/claude-code/')) return ''
  return real(path, ...rest)
}
const list = fs.readdirSync
fs.readdirSync = (path, ...rest) => (String(path) === '/var/lib/apt/lists' ? (process.env.FAKE_APT_LISTS === 'empty' ? [] : ['archive_Packages']) : list(path, ...rest))
const stat = fs.statSync, access = fs.accessSync
const there = p => (String(p) === '/usr/bin/konsole' ? '/bin/sh' : p)
fs.statSync = (path, ...rest) => stat(there(path), ...rest)
fs.accessSync = (path, ...rest) => access(there(path), ...rest)
syncBuiltinESMExports()

const reply = (status, body) => ({ ok: status === 200, status, headers: new Headers(), text: async () => JSON.stringify(body) })
globalThis.fetch = async url => {
  const how = process.env.FAKE_JIRA ?? 'ok'
  if (String(url).endsWith('/_edge/tenant_info')) return reply(200, { cloudId: '4f1c2a7e-acme' })
  if (how === 'slow') return new Promise(r => setTimeout(r, 600_000))
  return how === 'no' ? reply(401, {}) : reply(200, { displayName: 'Dev Moss' })
}
