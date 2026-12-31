import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { basename } from 'node:path'

const cli = basename(process.argv[1])
const args = process.argv.slice(2)
const rest = args[0] === 'api' ? args.slice(1) : args
let method = 'GET'
let path = null
const fields = {}
for (let i = 0; i < rest.length; ) {
  const a = rest[i]
  if (a === '--hostname' || a === '-X' || a === '--method') {
    if (a !== '--hostname') method = rest[i + 1]
    i += 2
    continue
  }
  if (a === '-f' || a === '-F' || a === '--raw-field' || a === '--field') {
    const kv = rest[i + 1] ?? ''
    const at = kv.indexOf('=')
    fields[at < 0 ? kv : kv.slice(0, at)] = at < 0 ? '' : kv.slice(at + 1)
    i += 2
    continue
  }
  if (path === null) path = a
  i++
}
if (path === 'graphql') {
  const query = ['id', 'after']
    .filter(k => fields[k])
    .map(k => `${k}=${fields[k]}`)
    .join('&')
  if (query) path += `?${query}`
}

appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ cli, method, path, argv: args })}\n`)

const routesFile = process.env.FAKE_ROUTES ?? ''
const routes = routesFile && existsSync(routesFile) ? JSON.parse(readFileSync(routesFile, 'utf8')) : {}

const MISSING = Symbol('missing')
let r = MISSING
for (const key of [`${method} ${path}`, path]) {
  if (Object.hasOwn(routes, key)) {
    r = routes[key]
    break
  }
}
if (r === MISSING && path) {
  const m = /^(.*?)[?&]per_page=100&page=(\d+)$/.exec(path)
  if (m && m[2] === '1') {
    const k = Object.hasOwn(routes, `${method} ${m[1]}`) ? `${method} ${m[1]}` : m[1]
    if (Object.hasOwn(routes, k)) r = routes[k]
  } else if (m) r = []
}

const isObj = v => typeof v === 'object' && v !== null && !Array.isArray(v)
if (r === MISSING) {
  if (method === 'GET') {
    process.stderr.write(`HTTP 404: Not Found (fake: no route for ${path})\n`)
    process.exit(1)
  }
  process.exit(0)
}
if (isObj(r) && '_exit' in r) {
  process.stderr.write(`${r._stderr ?? ''}\n`)
  process.exit(r._exit)
}
if (isObj(r) && '_raw' in r) {
  process.stdout.write(r._raw)
  process.exit(0)
}
process.stdout.write(`${JSON.stringify(r)}\n`)
