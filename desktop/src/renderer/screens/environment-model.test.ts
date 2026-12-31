import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Environment } from '../../../../backend/services/settings/api.ts'
import { addressOf, afterSave, blankVariable, bodyOf, draftOf, flipped, isChanged, keptIn, matching, quickBody, renamed, secretsOf } from './environment-model.ts'
import { QA_URL } from '../../../../tests/fixtures/names.ts'

const QA: Environment = {
  id: 'a1',
  name: 'QA',
  instructions: 'Log in through /login.',
  variables: [
    { name: 'REGION', value: 'us-east-1', isSecret: false },
    { name: 'BASE_URL', value: 'https://qa.acme.example/', isSecret: false },
    { name: 'PASSWORD', isSecret: true },
  ],
}

test('an environment opened and not touched has nothing to save, and a saved secret is sent without a value', () => {
  const d = draftOf(QA)
  assert.equal(isChanged(d, QA), false)
  assert.deepEqual(bodyOf(d).variables.at(-1), { name: 'PASSWORD', isSecret: true })
  assert.equal(isChanged({ ...d, variables: [...d.variables, blankVariable()] }, QA), false, 'an empty row is not a change')
  assert.equal(isChanged({ ...d, name: 'QA 2' }, QA), true)
})

test('a renamed variable says what it was called, so its secret follows it', () => {
  const d = draftOf(QA)
  const v = renamed(d.variables[2], 'LOGIN_PASSWORD')
  assert.deepEqual(bodyOf({ ...d, variables: [v] }).variables, [{ name: 'LOGIN_PASSWORD', isSecret: true, from: 'PASSWORD' }])
})

test('a new variable named like a secret turns into one, and one you made plain stays plain', () => {
  const token = renamed(renamed(blankVariable(), 'API_TOKE'), 'API_TOKEN')
  assert.equal(token.isSecret, true)
  assert.equal(renamed(flipped(token), 'API_TOKEN_2').isSecret, false)
  assert.equal(renamed(blankVariable(), 'REGION').isSecret, false)
})

test('a saved secret made plain asks for a value, and turning it back keeps the saved one', () => {
  const plain = flipped(draftOf(QA).variables[2])
  assert.deepEqual([plain.isSecret, plain.value], [false, ''])
  assert.deepEqual(bodyOf({ ...draftOf(QA), variables: [plain] }).variables, [{ name: 'PASSWORD', isSecret: false }], 'left empty, the server refuses it')
  assert.equal(flipped(plain).value, null)
})

test('the menu shows an address and a count of secrets, and finds by either name or address', () => {
  assert.equal(addressOf(QA), 'qa.acme.example')
  assert.equal(addressOf({ ...QA, variables: [] }), '')
  assert.deepEqual([secretsOf(QA), secretsOf({ ...QA, variables: [] })], ['1 secret', '0 secrets'])
  assert.deepEqual(matching([QA], 'ACME', addressOf), [QA])
  assert.deepEqual(matching([QA], 'stage', addressOf), [])
  assert.deepEqual(matching([QA], 'qa', () => ''), [QA])
})

test('the note says where the secrets really are', () => {
  assert.match(keptIn({ store: 'keyring', hasKeyring: true }), /in your system keyring\.$/)
  assert.match(keptIn({ store: 'file', hasKeyring: true }), /Save their environment again/)
  assert.match(keptIn({ store: 'file', hasKeyring: false }), /no system keyring/)
})

test('an environment made on the tester card keeps its password a secret, leaves out what is empty, and completes its URL', () => {
  const quick = { name: ' QA ', url: 'qa.acme.example', username: 'sam', password: ' pa ss ' }
  assert.deepEqual(quickBody(quick), {
    name: 'QA',
    instructions: '',
    variables: [
      { name: 'URL', isSecret: false, value: QA_URL },
      { name: 'USERNAME', isSecret: false, value: 'sam' },
      { name: 'PASSWORD', isSecret: true, value: ' pa ss ' },
    ],
  })
  const urlOf = (url: string) => quickBody({ name: 'QA', url, username: '', password: '' }).variables
  assert.deepEqual(urlOf(''), [])
  assert.equal(urlOf('localhost:3000')[0]?.value, 'http://localhost:3000')
  assert.equal(urlOf('http://qa.acme.example')[0]?.value, 'http://qa.acme.example')
})

test('what you type while an environment is saved stays, on the environment that was saved', () => {
  const sent = { ...draftOf(null), name: 'QA', variables: [renamed(blankVariable(), 'PASSWORD')].map(v => ({ ...v, value: 'pass word' })) }
  const saved: Environment = { id: 'a1', name: 'QA', instructions: '', variables: [{ name: 'PASSWORD', isSecret: true }] }
  assert.deepEqual(bodyOf(afterSave(sent, sent, saved) ?? sent), bodyOf(draftOf(saved)), 'nothing typed, so it shows what was saved')
  const typed = { ...sent, instructions: 'Log in first', variables: sent.variables.map(v => renamed(v, 'LOGIN_PASSWORD')) }
  const kept = afterSave(typed, sent, saved)
  assert.deepEqual([kept?.id, kept?.instructions], ['a1', 'Log in first'])
  assert.deepEqual(kept && bodyOf(kept).variables, [{ name: 'LOGIN_PASSWORD', isSecret: true, value: 'pass word', from: 'PASSWORD' }])
  const other = draftOf(QA)
  assert.equal(afterSave(other, sent, saved), other, 'another one opened meanwhile stays open')
  assert.equal(afterSave(null, sent, saved), null)
  const blank = draftOf(null)
  assert.equal(afterSave(blank, sent, saved), blank, 'a new one added meanwhile stays new, so saving it never overwrites the first')
})
