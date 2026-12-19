import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { EFFORTS, FILER_MODELS, MODELS, MODEL_IDS, type Model, effortsOf, fitEffort, model, modelEfforts, modelName } from './models.ts'
import { EFFORT, row } from './catalog.ts'

const CONF = join(dirname(fileURLToPath(import.meta.url)), '..')

test('every picker offers the same models, in the same order', () => {
  assert.deepEqual(MODEL_IDS, ['fable', 'opus', 'sonnet', 'haiku'])
  assert.deepEqual(
    row('newAgent.task.model').choices.map(c => c.value),
    ['default', ...MODEL_IDS],
  )
  assert.deepEqual(
    row('todo.handoff.model').choices.map(c => c.value),
    MODEL_IDS,
  )
})

test('the filer offers the models marked for it, the smallest first, with their versions', () => {
  assert.deepEqual(FILER_MODELS, [
    ['haiku', 'haiku 5.5'],
    ['sonnet', 'sonnet 5.5'],
    ['fable', 'fable 5.2'],
  ])
  assert.deepEqual(row('todo.filing.model').choices, [
    { value: 'haiku', label: 'haiku 5.5' },
    { value: 'sonnet', label: 'sonnet 5.5' },
    { value: 'fable', label: 'fable 5.2' },
  ])
})

test('each model has an API id; an unknown one has none', () => {
  for (const m of MODELS) assert.match(m.api, /^claude-[a-z]+-\d+-\d+$/)
  assert.equal(model('haiku')!.api, 'claude-haiku-5-5')
  assert.equal(model('nope'), undefined)
  assert.equal(model('fable')!.api, 'claude-fable-5-2')
})

test('no other source file names a model', () => {
  const ids = MODEL_IDS.join('|')
  const named = new RegExp(`'(?:${ids})'\\s*,\\s*'(?:${ids})(?: [\\d.]+)?'|claude-(?:${ids})-\\d`)
  const files: string[] = []
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f)
      if (statSync(p).isDirectory()) walk(p)
      else if ((p.endsWith('.ts') && !p.endsWith('.test.ts')) || dirname(p).endsWith('/bin')) files.push(p)
    }
  }
  walk(CONF)
  const found = files.filter(p => !p.endsWith('/settings/models.ts') && named.test(readFileSync(p, 'utf8')))
  assert.deepEqual(
    found.map(p => relative(CONF, p)),
    [],
  )
})

test('every model takes max effort, and its levels keep the order of every level', () => {
  for (const m of MODELS as readonly Model[]) {
    assert.ok(m.efforts.includes('max'), m.id)
    assert.deepEqual(m.efforts, EFFORTS.filter(e => m.efforts.includes(e)), m.id)
  }
  assert.deepEqual(EFFORT, ['default', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(row('newAgent.task.effort').choices.map(c => c.value), [...EFFORT])
})

test("an effort a model doesn't take falls to the nearest level below it", () => {
  const few = { id: 'few', label: 'few', api: 'few', efforts: ['low', 'medium', 'high'] } as const
  ;(MODELS as unknown as Model[]).push(few)
  try {
    assert.deepEqual(effortsOf('few'), ['low', 'medium', 'high'])
    assert.equal(fitEffort('few', 'max'), 'high')
    assert.equal(fitEffort('few', 'xhigh'), 'high')
    assert.equal(fitEffort('few', 'medium'), 'medium')
    assert.equal(fitEffort('few', 'default'), 'default')
    assert.deepEqual(modelEfforts(EFFORT, 'few'), ['default', 'low', 'medium', 'high'])
  } finally {
    ;(MODELS as unknown as Model[]).pop()
  }
  assert.equal(fitEffort('opus', 'max'), 'max')
  assert.deepEqual(effortsOf('default'), EFFORTS)
  assert.equal(fitEffort('claude-somebody-9', 'max'), 'max')
})

test('a model id reads as its family and version', () => {
  for (const [api, name] of [
    ['claude-opus-5-5', 'Opus 5.5'],
    ['claude-haiku-4-5-20251001', 'Haiku 4.5'],
    ['claude-opus-4-20250514', 'Opus 4'],
    ['claude-sonnet-5-5[1m]', 'Sonnet 5.5'],
    ['claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022'],
    ['other', 'other'],
  ] as const)
    assert.equal(modelName(api), name)
})
