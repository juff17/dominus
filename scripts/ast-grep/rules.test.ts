import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { COUNTED } from '../ratchets/ratchets.ts'

const read = (...path: string[]) => parse(readFileSync(join(import.meta.dirname, ...path), 'utf8'))

for (const [rules, tests] of [['rules', 'tests'], ['counted', 'counted-tests']] as const)
  test(`every rule in ${rules} says what to do, and has code it must catch and code it must allow`, () => {
    const names = readdirSync(join(import.meta.dirname, rules)).map(f => f.replace(/\.yml$/, ''))
    assert.ok(names.length > 0)
    for (const name of names) {
      const rule = read(rules, `${name}.yml`)
      assert.deepEqual([rule.id, rule.language, Boolean(rule.message)], [name, 'Tsx', true], `${name}.yml needs its file name as its id, language Tsx, which sgconfig.yml uses for every script, and a message`)
      const file = join(tests, `${name}-test.yml`)
      assert.ok(existsSync(join(import.meta.dirname, file)), `add scripts/ast-grep/${file}`)
      const { id, valid, invalid } = read(file)
      assert.equal(id, name)
      assert.ok(valid?.length && invalid?.length, `${file} needs both valid and invalid code`)
    }
  })

test('every rule a ratchet counts by is there, because a missing one counts nothing and passes', () => {
  assert.deepEqual(readdirSync(join(import.meta.dirname, 'counted')).sort(), Object.values(COUNTED).map(id => `${id}.yml`).sort())
})
