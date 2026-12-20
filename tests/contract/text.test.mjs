import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, failure } from '../harness.mjs'

const { TEXT, lookup } = await import(join(CONF, 'core/text.ts'))
const { SECTIONS } = await import(join(CONF, 'settings/catalog.ts'))

const modules = readdirSync(CONF, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
const source = Object.fromEntries(modules.map(f => [f, readFileSync(join(CONF, f), 'utf8')]))

function named(fn) {
  const out = []
  for (const [file, text] of Object.entries(source))
    for (const m of text.matchAll(new RegExp(`\\b${fn}\\(\\s*'([^'$]+)'`, 'g'))) out.push({ file, path: m[1] })
  return out
}

test('the modules are found', () => {
  assert.ok(modules.length > 50, `found only ${modules.length}`)
})

const isPlural = v => v && typeof v === 'object' && !Array.isArray(v) && typeof v.other === 'string' && Object.keys(v).every(k => k === 'one' || k === 'other')

test('every string path the code names is a string in text.json', () => {
  const bad = named('t')
    .filter(({ path }) => {
      const v = lookup(path)
      return typeof v !== 'string' && !isPlural(v)
    })
    .map(({ file, path }) => `${file}: t('${path}')`)
  assert.deepEqual(bad, [], failure('Add each path to backend/core/text.json, or fix the name passed to t().', bad))
})

test('every part the code walks is in text.json', () => {
  const bad = named('text')
    .filter(({ path }) => {
      const v = lookup(path)
      return !v || typeof v !== 'object'
    })
    .map(({ file, path }) => `${file}: text('${path}')`)
  assert.deepEqual(bad, [], failure('Add each part to backend/core/text.json, or fix the name passed to text().', bad))
})

test('text.json holds only text: strings, lists and objects of them', () => {
  const bad = []
  const walk = (v, path) => {
    if (typeof v === 'string') return
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k)
    else if (typeof v !== 'boolean') bad.push(`${path}: ${JSON.stringify(v)}`)
  }
  walk(TEXT, '')
  assert.deepEqual(bad, [], failure('backend/core/text.json takes only strings, lists and objects of them. Keep numbers and null in code.', bad))
})

test('every setting, section, heading and fixed row has its words in text.json', () => {
  const bad = []
  for (const s of SECTIONS) {
    if (!TEXT.settings.sections[s.id]?.name) bad.push(`section ${s.id}`)
    for (const r of s.rows) {
      if (r.key && !TEXT.settings.rows[r.key]?.label) bad.push(`row ${r.key}`)
      const heads = Object.values(TEXT.settings.sections[s.id]?.heads ?? {}).map(h => (typeof h === 'object' ? h.name : h))
      if (r.head && !heads.includes(r.head)) bad.push(`heading ${s.id}: ${r.head}`)
    }
  }
  assert.deepEqual(bad, [], failure('Add the words for each one to backend/core/text.json, under settings.sections or settings.rows.', bad))
})

test('every {name} in a string is a plain word, so fill() can fill it', () => {
  const bad = []
  const walk = (v, path) => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(/\{([^}]*)\}/g)) if (!/^\w+$/.test(m[1])) bad.push(`${path}: {${m[1]}}`)
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`)
  }
  walk(TEXT, '')
  assert.deepEqual(bad, [], failure('Rename each placeholder to one plain word, such as {title}, and pass it under that name.', bad))
})

test('settings read in the house style: no semicolons, American spelling', () => {
  const bad = []
  const walk = (v, path) => {
    if (typeof v === 'string') {
      if (v.includes(';')) bad.push(`${path}: a semicolon in "${v.slice(0, 80)}"`)
      const british = /\b\w*(?:colour|behaviour|favourite|cancelled|organis|recognis)\w*/i.exec(v)
      if (british) bad.push(`${path}: "${british[0]}"`)
    } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`)
  }
  walk(TEXT.settings, 'settings')
  assert.deepEqual(bad, [], `Split the text into sentences or lines in backend/core/text.json, and spell it the American way.\n${bad.join('\n')}`)
})
