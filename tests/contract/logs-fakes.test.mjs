import assert from 'node:assert/strict'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { CONF, REPO, sandbox } from '../harness.mjs'

const { loadReal } = await import(join(REPO, 'scripts', 'fakes', 'shape.ts'))
const { run } = await import(join(CONF, 'core', 'proc.ts'))
const { containers, inspect } = await import(join(CONF, 'services', 'logs', 'docker.ts'))
const { dockerState } = await import(join(CONF, 'services', 'watchers', 'logs-docker.ts'))
const FAKES = join(REPO, 'tests', 'fixtures', 'logs')
const { flags } = loadReal()

const box = sandbox('logs-fakes')
after(() => box.cleanup())
chmodSync(box.write('bin/docker', `#!/bin/sh\nexec '${process.execPath}' '${join(FAKES, 'fake-docker.mjs')}' "$@"\n`), 0o755)
box.write('docker.json', { containers: [{ id: 'a'.repeat(64), name: 'shop-api-1', state: 'exited', says: 'Exited (137) 2 minutes ago', image: 'shop:1', project: 'shop', service: 'api', folder: '/srv/shop', n: '1', exit: 137, oom: true, restarts: 4 }] })
process.env.PATH = `${join(box.root, 'bin')}:${process.env.PATH}`
process.env.FAKE_LOGS_DIR = box.root
const id = 'a'.repeat(64)

test('the fake docker and kubectl take only flags the real ones have', () => {
  const knownIn = file => JSON.parse((/^const KNOWN = (\[.*\])$/m.exec(readFileSync(join(FAKES, file), 'utf8'))?.[1] ?? '[]').replaceAll("'", '"'))
  const of = cli => new Set(Object.entries(flags).filter(([name]) => name.startsWith(`${cli} `)).flatMap(([, found]) => found))
  const docker = knownIn('fake-docker.mjs')
  const kubectl = knownIn('fake-kubectl.mjs').map(f => `--${f}`)
  assert.ok(docker.length > 5 && kubectl.length > 10)
  assert.deepEqual(docker.filter(f => !of('docker').has(f)), [])
  assert.deepEqual(kubectl.filter(f => !of('kubectl').has(f)), [])
})

test('the logs screen and the log watcher read each column they ask docker for as what it is', async () => {
  assert.deepEqual(await containers({ run }), [{ id, name: 'shop-api-1', state: 'exited', says: 'Exited (137) 2 minutes ago', image: 'shop:1', project: 'shop', service: 'api', folder: '/srv/shop', n: '1' }])
  assert.deepEqual((await inspect({ run }, [id])).get(id), { status: 'exited', startedAt: '2026-12-16T10:00:00Z', exit: 137, oom: true, restarts: 4 })
  assert.deepEqual(await dockerState(id), { status: 'exited', exit: '137', restarts: 4, oom: true })
  assert.equal(await dockerState('gone'), null)
})
