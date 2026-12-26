import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { world } from '../../tests/e2e/world.mjs'
import { REACT, RUNTIME } from './browser.mjs'
import { CANVAS, DESKTOP, DIST, SAMPLES, VENDOR } from './paths.mjs'

const FIRST = { tickets: '/v1/tickets', logins: '/v1/logins' }
const LATER = {
  settings: '/v1/settings',
  todos: '/v1/todos',
  prs: '/v1/prs',
  pipelines: '/v1/pipelines',
  jira: '/v1/jira',
  terminal: '/v1/terminal',
  environments: '/v1/environments',
  automations: '/v1/automations',
  dictation: '/v1/dictation',
  prompts: '/v1/prompts',
  hub: '/v1/hub',
  logs_places: '/v1/logs/places',
  tickets_fields: '/v1/tickets/fields',
}
const SHA256 = {
  'react.production.min.js': 'd949f1c3687aedadcedac85261865f29b17cd273997e7f6b2bfc53b2f9d4c4dd',
  'react-dom.production.min.js': '35f4f974f4b2bcd44da73963347f8952e341f83909e4498227d4e26b98f66f0d',
}

async function saveReplies(daemon, endpoints) {
  for (const [name, path] of Object.entries(endpoints)) {
    const { status, body } = await daemon.get(path)
    if (status !== 200) throw new Error(`${path} answered ${status}`)
    writeFileSync(join(SAMPLES, `${name}.json`), JSON.stringify(body, null, 1))
  }
}

async function ticketsRead(daemon) {
  for (let tries = 0; tries < 100; tries++) {
    const { body } = await daemon.get(FIRST.tickets)
    if (body.fetch.state !== 'loading') return
    await sleep(100)
  }
  throw new Error('the fake Jira board was never read')
}

async function sampleReplies() {
  const fake = await world()
  try {
    const daemon = await fake.dominusd()
    await saveReplies(daemon, FIRST)
    await ticketsRead(daemon)
    await saveReplies(daemon, LATER)
  } finally {
    await fake.close()
  }
}

async function fetchReact() {
  for (const [pkg, file] of Object.entries(REACT)) {
    const path = join(VENDOR, file)
    if (existsSync(path)) continue
    const res = await fetch(`https://cdn.jsdelivr.net/npm/${pkg}/umd/${file}`)
    if (!res.ok) throw new Error(`${file} answered ${res.status}`)
    const bytes = Buffer.from(await res.arrayBuffer())
    if (createHash('sha256').update(bytes).digest('hex') !== SHA256[file]) throw new Error(`${file} isn't the file we expect`)
    writeFileSync(path, bytes)
  }
}

const node = file => execFileSync(process.execPath, [file], { cwd: DESKTOP, stdio: 'inherit' })
rmSync(DIST, { recursive: true, force: true })
for (const dir of [DIST, SAMPLES, VENDOR]) mkdirSync(dir, { recursive: true })
node(join(DESKTOP, 'build.mjs'))
cpSync(join(DESKTOP, 'dist'), DIST, { recursive: true })
await Promise.all([fetchReact(), sampleReplies()])
for (const file of ['gallery/build.mjs', 'areas/tray-make.mjs', 'areas/install-make.mjs']) node(join(CANVAS, file))
console.log('ready: node canvas/capture.mjs <page>')
if (!existsSync(RUNTIME)) console.log(`Boards can't be compared with the app yet: the README says how to get ${RUNTIME}`)
process.exit(0)
