import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, sandbox } from '../harness.mjs'
import { needs } from '../fixtures/shell/lib.mjs'

const settings = await import(join(CONF, 'settings/catalog.ts'))
const answers = await import(join(CONF, '../install/walkthrough/answers.ts'))
const read = f => readFileSync(f, 'utf8')

function jqReads(script, key, files) {
  const program = [...read(script).matchAll(/\bjq -r '([^']*)' "\$settings"/g)].map(m => m[1]).find(p => p.includes(`"${key}"`))
  assert.ok(program, `${script} reads ${key} with jq`)
  const box = sandbox('contract-jq')
  try {
    return files.map((content, i) => {
      const r = spawnSync('jq', ['-r', program, box.write(`settings-${i}.json`, content)], { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      return r.stdout.trim()
    })
  } finally {
    box.cleanup()
  }
}

function readsBool(script, key) {
  const row = settings.row(key)
  assert.equal(row.type, 'bool', key)
  assert.deepEqual(jqReads(script, key, [{}, { other: false }, { [key]: false }, { [key]: true }]), [
    String(row.default),
    String(row.default),
    'false',
    'true',
  ])
}

test('the fetch-before-worktree hook’s jq reads worktree.fetch with the same default', { skip: needs('jq') }, () => {
  readsBool(join(CONF, '../plugins/dominus/hooks/fetch-before-worktree.sh'), 'worktree.fetch')
})

test('no key of settings.json or install.json names a token, password or API key, as agents can read both files', () => {
  const box = sandbox('contract-answers')
  try {
    const file = join(box.root, 'install.json')
    answers.saveAnswers({ asked: true, desktop: true }, file)
    const keys = [...settings.ROWS.map(r => r.key), ...Object.keys(JSON.parse(read(file))), ...Object.keys(answers.loadAnswers(file))]
    assert.ok(keys.length > 10)
    assert.deepEqual(
      keys.filter(k => /token|passw|secret|api[_.-]?key|credential/i.test(k)),
      [],
      'A tracker token turned up in settings.json or install.json. Agents can read those files, so the Jira token goes only to the system keyring, or to .env (0600) when there is no keyring.',
    )
  } finally {
    box.cleanup()
  }
})
