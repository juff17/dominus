import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'

import { type EnvironmentInput, EnvironmentProblem, type Place, fillEnvironment, listEnvironments, removeEnvironment, saveEnvironment, secretsFile } from './environments.ts'
import type { Keyring } from './keyring.ts'
import { QA_SECRET, QA_URL, QA_VALUES } from '../../tests/fixtures/names.ts'

const QA: EnvironmentInput = {
  name: ' QA ',
  instructions: 'Use the tenant "qa-bots".\r\nDelete what you create.',
  variables: QA_VALUES,
}

function fakeKeyring(takes = true): Keyring & { held: Map<string, string> } {
  const held = new Map<string, string>()
  return {
    held,
    get: a => held.get(a) ?? null,
    set: (a, _label, secret) => takes && !!held.set(a, secret),
    clear: a => held.delete(a),
  }
}
const place = (keyring: Keyring | null = null): Required<Place> => ({ file: join(mkdtempSync(join(tmpdir(), 'environments-')), 'environments.json'), keyring })
const text = (path: string): string => readFileSync(path, 'utf8')
const saved = (p: Place, input = QA, id: string | null = null) => {
  const e = saveEnvironment(id, input, p)
  assert.ok(e)
  return e
}
const refused = (p: Place, change: Partial<EnvironmentInput>, field: string, id: string | null = null) =>
  assert.throws(
    () => saveEnvironment(id, { ...QA, name: 'Other', ...change }, p),
    (err: unknown) => err instanceof EnvironmentProblem && err.field === field && !err.message.includes(QA_SECRET),
    JSON.stringify(change).slice(0, 80),
  )

test('a secret goes to the keyring and never to the file or the view', () => {
  const ring = fakeKeyring()
  const p = place(ring)
  const e = saved(p)
  assert.deepEqual(e, {
    id: e.id,
    name: 'QA',
    instructions: 'Use the tenant "qa-bots".\nDelete what you create.',
    variables: [
      { name: 'BASE_URL', value: QA_URL, isSecret: false },
      { name: 'PASSWORD', isSecret: true },
    ],
  })
  assert.deepEqual([...ring.held.values()], [QA_SECRET])
  assert.ok(!text(p.file).includes(QA_SECRET))
  assert.deepEqual(listEnvironments(p), { environments: [e], store: 'keyring', hasKeyring: true })
  assert.deepEqual(fillEnvironment(e.id, p), { id: e.id, name: 'QA', instructions: e.instructions, values: QA.variables })
})

test('with no keyring, or one that refuses, secrets go to a private file beside the list', () => {
  for (const ring of [null, fakeKeyring(false)]) {
    const p = place(ring)
    const e = saved(p)
    assert.ok(!text(p.file).includes(QA_SECRET))
    assert.equal(statSync(secretsFile(p.file)).mode & 0o777, 0o600)
    assert.equal(dirname(secretsFile(p.file)), dirname(p.file))
    assert.equal(listEnvironments(p).store, 'file')
    assert.deepEqual(fillEnvironment(e.id, p), { id: e.id, name: 'QA', instructions: e.instructions, values: QA_VALUES })
  }
})

test('saving again keeps a secret that was not typed again, follows a rename, and drops what was removed', () => {
  const ring = fakeKeyring()
  const p = place(ring)
  const { id } = saved(p)
  saved(p, { ...QA, variables: [{ name: 'PASSWORD', isSecret: true }] }, id)
  assert.deepEqual(fillEnvironment(id, p), { id, name: 'QA', instructions: 'Use the tenant "qa-bots".\nDelete what you create.', values: [{ name: 'PASSWORD', value: QA_SECRET, isSecret: true }] })
  saved(p, { ...QA, variables: [{ name: 'LOGIN_PASSWORD', from: 'PASSWORD', isSecret: true }] }, id)
  assert.deepEqual([...ring.held], [[`test-env:${id}:LOGIN_PASSWORD`, QA_SECRET]])
  saved(p, { ...QA, variables: [] }, id)
  assert.equal(ring.held.size, 0)
})

test('a plain value can become secret as it is, but a secret is never shown by making it plain', () => {
  const ring = fakeKeyring()
  const p = place(ring)
  const { id } = saved(p, { ...QA, variables: [{ name: 'API_KEY', value: 'key-12345', isSecret: false }] })
  saved(p, { ...QA, variables: [{ name: 'API_KEY', isSecret: true }] }, id)
  assert.deepEqual([...ring.held.values()], ['key-12345'])
  assert.ok(!text(p.file).includes('key-12345'))
  refused(p, { variables: [{ name: 'API_KEY', isSecret: false }] }, 'variables[0]', id)
  saved(p, { ...QA, variables: [{ name: 'API_KEY', value: 'now-public', isSecret: false }] }, id)
  assert.equal(ring.held.size, 0)
})

test('a refused save changes nothing', () => {
  const ring = fakeKeyring()
  const p = place(ring)
  const { id } = saved(p)
  const before = text(p.file)
  refused(p, { variables: [{ name: 'PASSWORD', value: 'another-one', isSecret: true }, { name: 'TOKEN', isSecret: true }] }, 'variables[1]', id)
  assert.equal(text(p.file), before)
  assert.deepEqual([...ring.held.values()], [QA_SECRET])
})

test('what can’t be a nickname, a variable or a secret is refused with the field it is in', () => {
  const p = place()
  saved(p)
  const secret = (value: string) => ({ variables: [{ name: 'TOKEN', value, isSecret: true }] })
  refused(p, { name: '  ' }, 'name')
  refused(p, { name: 'x'.repeat(41) }, 'name')
  refused(p, { name: 'qa' }, 'name')
  refused(p, { instructions: 'x'.repeat(4001) }, 'instructions')
  for (const name of ['', '1A', 'A-B', 'A B', 'PATH', 'ld_preload', 'NODE_OPTIONS', 'DOMINUS_X', 'PLAYWRIGHT_MCP_CONFIG']) refused(p, { variables: [{ name, value: 'x', isSecret: false }] }, 'variables[0]')
  refused(p, { variables: [QA.variables[0], QA.variables[0]] }, 'variables[1]')
  for (const value of ['', 'abc', 'two\nlines', ' spaced ', `'"\``]) refused(p, secret(value), 'variables[0]')
})

test('an environment that is gone, or whose secret can’t be read, is told apart', () => {
  const ring = fakeKeyring()
  const p = place(ring)
  const { id } = saved(p)
  assert.equal(saveEnvironment('000000000000', QA, p), null)
  assert.deepEqual(fillEnvironment('000000000000', p), { gone: true })
  ring.held.clear()
  assert.deepEqual(fillEnvironment(id, p), { missing: 'PASSWORD', name: 'QA' })
  assert.equal(removeEnvironment(id, p), true)
  assert.equal(removeEnvironment(id, p), false)
  assert.deepEqual(listEnvironments(p).environments, [])
})

test('a broken file is an error, not an empty list the next save would write over', () => {
  const p = place()
  writeFileSync(p.file, '{ broken')
  assert.throws(() => listEnvironments(p))
  assert.throws(() => saveEnvironment(null, QA, p))
  assert.equal(text(p.file), '{ broken')
})

test('a damaged secrets file is kept aside when the next secret is saved', () => {
  const p = place()
  const secrets = secretsFile(p.file)
  writeFileSync(secrets, '{ broken')
  const { id } = saved(p)
  assert.deepEqual(fillEnvironment(id, p), { id, name: 'QA', instructions: 'Use the tenant "qa-bots".\nDelete what you create.', values: QA_VALUES })
  const kept = readdirSync(dirname(secrets)).filter(f => f.startsWith(`${basename(secrets)}.broken-`))
  assert.deepEqual(kept.map(f => text(join(dirname(secrets), f))), ['{ broken'])
})

test('a variable with no name is named in plain words', () => {
  assert.throws(() => saveEnvironment(null, { ...QA, variables: [{ name: ' ', value: 'x', isSecret: false }] }, place()), /Give every variable a name/)
})
