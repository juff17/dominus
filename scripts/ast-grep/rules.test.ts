import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { parse } from 'yaml'

import { ROOT } from '../files.ts'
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

function lint(t: TestContext, bin: string, args: string[], code: string): { exit: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'async-rules-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'tsconfig.json'), '{ "compilerOptions": { "target": "esnext", "module": "nodenext", "strict": true, "types": [] } }')
  writeFileSync(join(dir, 'code.ts'), code)
  const r = spawnSync(join(ROOT, 'node_modules', '.bin', bin), [...args, join(dir, 'code.ts')], { cwd: ROOT, encoding: 'utf8' })
  return { exit: r.status, out: r.stdout + r.stderr }
}

const LINT = ['-c', '.oxlintrc.json', '--deny-warnings']
const SAVE = 'async function save(n: number): Promise<number> { return n }\n'

test('a promise nobody waits for fails and says what to do, and await or void lets it through', t => {
  const lost = lint(t, 'oxlint', LINT, `${SAVE}save(1)\n`)
  assert.notEqual(lost.exit, 0)
  assert.match(lost.out, /no-floating-promises.*must be awaited/)
  for (const kept of ['void save(1)', 'await save(1)', 'const one = save(1); await one']) {
    const r = lint(t, 'oxlint', LINT, `${SAVE}${kept}\nexport {}\n`)
    assert.equal(r.exit, 0, `${kept}: ${r.out}`)
  }
})

test('a switch that misses a case of its type fails, even with a default, and one that names them all passes', t => {
  const on = (cases: string) => `type State = 'open' | 'merged' | 'closed'\nexport function word(s: State): string {\n  switch (s) {\n${cases}\n  }\n}\n`
  const two = "case 'open': return 'Open'\ncase 'merged': return 'Merged'"
  for (const missed of [`${two}\ndefault: return ''`, `${two}\n}\nswitch (s) {\ncase 'closed': return ''\ndefault: return ''`]) {
    const r = lint(t, 'oxlint', LINT, on(missed))
    assert.notEqual(r.exit, 0, missed)
    assert.match(r.out, /switch-exhaustiveness-check.*not exhaustive/)
  }
  const whole = lint(t, 'oxlint', LINT, on(`${two}\ncase 'closed': return 'Closed'`))
  assert.equal(whole.exit, 0, whole.out)
})

test('a line marked as meant to be there is not counted, and an unmarked one beside it is', t => {
  const code = `// ast-grep-ignore: fixed-wait\nawait sleep(300)\nawait sleep(400)\n`
  const r = lint(t, 'ast-grep', ['scan', '-c', 'sgconfig-counted.yml', '--json=compact'], code)
  const found = (JSON.parse(r.out) as { ruleId: string; text: string }[]).map(m => [m.ruleId, m.text]).sort()
  assert.deepEqual(found, [['fixed-wait', 'sleep(400)']])
})
