#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { PROJECT, pullUrl } from '../names.ts'
import { FLAGS, writeProblem } from './writes.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const [cli, ...args] = process.argv.slice(2)
const { errors } = JSON.parse(readFileSync(join(HERE, 'real.json'), 'utf8'))
const fail = what => {
  const { exit, out, err } = errors[`${cli} ${what}`]
  process.stdout.write(out)
  process.stderr.write(err)
  process.exit(exit)
}

if (process.env.FAKE_FORGE_CALLS) appendFileSync(process.env.FAKE_FORGE_CALLS, `${JSON.stringify([cli, ...args])}\n`)

if ((process.env.FAKE_FORGE_DOWN ?? '').split(',').includes(cli)) fail('logged out')

if (args[0] === 'auth' && args[1] === 'status') {
  const host = args[args.indexOf('--hostname') + 1] ?? 'github.com'
  const word = cli === 'gh' ? 'account' : 'as'
  const text = `${host}\n  ✓ Logged in to ${host} ${word} jd (keyring)\n  - Active account: true\n  - Token scopes: 'gist', 'read:org', 'repo'\n`
  if (cli === 'gh') process.stdout.write(text)
  else process.stderr.write(text)
  process.exit(0)
}

for (let i = 1; i < args.length; i++) {
  if (!args[i].startsWith('-')) continue
  if (!FLAGS.includes(args[i])) {
    process.stderr.write(`unknown flag: ${args[i]}\n`)
    process.exit(1)
  }
  i++
}

const UNIT = { m: 60e3, h: 3600e3, d: 86400e3 }
const times = text => text.replace(/"@-(\d+)([mhd])"/g, (_, n, u) => JSON.stringify(new Date(Date.now() - Number(n) * UNIT[u]).toISOString()))

function file() {
  if (cli === 'gh' && args.includes('graphql')) return 'gh-graphql.json'
  const path = args.at(-1) ?? ''
  const [base, query = ''] = path.split('?')
  if (cli === 'glab' && base === 'merge_requests') return /scope=created_by_me/.test(query) ? 'glab/merge_requests_mine.json' : /scope=assigned_to_me/.test(query) ? 'glab/merge_requests_assigned.json' : 'glab/merge_requests_review.json'
  const more = /scope=tags/.test(query) ? '_tags' : /head_sha=/.test(query) ? '_pr' : ''
  const type = /\/(logs|trace)$/.test(base) ? 'txt' : 'json'
  return `${cli === 'gh' ? 'gh' : 'glab'}/${base.replaceAll('/', '_')}${more}.${type}`
}

const name = file()
const said = join(process.env.FAKE_FORGE_SAID ?? HERE, name)
const parent = process.ppid
async function silentWhile(isSilent) {
  while (isSilent()) {
    if (process.ppid !== parent) process.exit(1)
    // ast-grep-ignore: await-in-loop
    await sleep(50)
  }
}
if (existsSync(`${said}.hang`)) {
  process.on('SIGTERM', () => {})
  await silentWhile(() => true)
}
if (existsSync(`${said}.err`)) {
  process.stderr.write(readFileSync(`${said}.err`, 'utf8'))
  process.exit(1)
}
if (args.includes('-X')) {
  const valuesOf = (...flags) => args.filter((_, i) => flags.includes(args[i - 1]))
  const [method] = valuesOf('-X')
  const path = args.find((a, i) => i > 0 && !a.startsWith('-') && !FLAGS.includes(args[i - 1])) ?? ''
  const [input] = valuesOf('--input')
  const isJson = valuesOf('-H').some(h => h.includes('application/json'))
  const problem = writeProblem(cli, method, path, isJson ? Object.keys(JSON.parse(readFileSync(input, 'utf8'))) : [...new Set(valuesOf('-f', '-F').map(f => f.slice(0, f.indexOf('='))))])
  if (problem) {
    process.stderr.write(`${cli}: ${problem} (HTTP 404)\n`)
    process.exit(1)
  }
  const answer = join(process.env.FAKE_FORGE_SAID ?? HERE, `${cli}-${method}`, `${path.replaceAll('/', '_')}.json`)
  if (existsSync(`${answer}.lost`)) {
    const { how, then = {} } = JSON.parse(readFileSync(`${answer}.lost`, 'utf8'))
    for (const [read, now] of Object.entries(then)) {
      const to = join(process.env.FAKE_FORGE_SAID ?? HERE, read)
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, JSON.stringify(now))
    }
    if (how === 'silence') await silentWhile(() => true)
    process.stderr.write(`Post "https://${valuesOf('--hostname')[0]}/${path}": unexpected EOF\n`)
    process.exit(1)
  }
  process.stdout.write(existsSync(answer) ? readFileSync(answer, 'utf8') : '{}')
  process.exit(0)
}
const path = existsSync(said) ? said : join(HERE, name)
if (!name || !existsSync(path)) fail('missing')
let body = times(readFileSync(path, 'utf8'))
const many = Number(process.env.FAKE_FORGE_MANY ?? 0)
if (cli === 'gh' && many) {
  const json = JSON.parse(body)
  const first = json.data.mine.nodes[0]
  for (let i = 0; i < many; i++)
    json.data.mine.nodes.push({ ...first, number: 200 + i, title: `Change ${i}`, url: `https://github.com/jd/many/pull/${200 + i}`, repository: { nameWithOwner: 'jd/many' }, createdAt: new Date(Date.now() - (60 + i) * 86400e3).toISOString() })
  body = JSON.stringify(json)
}
if (cli === 'gh' && args.includes('graphql') && process.env.FAKE_FORGE_ASSIGNED) {
  const json = JSON.parse(body)
  const bump = { ...json.data.review.nodes[0], number: 246, title: 'Bump the npm group', url: pullUrl(246), repository: { nameWithOwner: PROJECT }, author: { __typename: 'Bot', login: 'dependabot' }, reviewRequests: { nodes: [] } }
  json.data.assigned.nodes = [bump, null]
  body = JSON.stringify(json)
}
if (existsSync(`${said}.hold`)) {
  writeFileSync(`${said}.held`, '')
  await silentWhile(() => existsSync(`${said}.hold`))
}
process.stdout.write(body)
