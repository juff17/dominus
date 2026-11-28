// Contract: the Settings keys pr-babysit, pipeline-watch and log-watcher
// (Python) read are settings.ts's, with the same defaults and ranges, and
// both sides read one settings file alike where their checks agree.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO, sandbox } from '../harness.mjs'
import { LOGGER, SCRIPTS, nodeJson, needs } from '../fixtures/shell/lib.mjs'

const settings = await import(join(CONF, 'settings/catalog.ts'))
const read = f => readFileSync(f, 'utf8')
const skipPython = needs('python3')
const pyValue = s => (s === 'True' ? true : s === 'False' ? false : s.startsWith('"') ? s.slice(1, -1) : Number(s))
const pyTuple = s =>
  s
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)
    .map(pyValue)

// [file, kind, key, default, min/choices, max]
function pythonReads() {
  const out = []
  const files = { 'watch_pr.py': join(SCRIPTS, 'watch_pr.py'), 'approval.py': join(SCRIPTS, 'approval.py'), 'watch_logs.py': join(LOGGER, 'watch_logs.py'), 'watch_pipeline.py': join(REPO, 'hub-plugin/skills/pipeline-watch/scripts/watch_pipeline.py') }
  for (const [name, file] of Object.entries(files)) {
    const text = read(file)
    for (const m of text.matchAll(/\bsetting\("([\w.]+)", (\d+), (\d+), (\d+)\)/g)) out.push([name, 'number', m[1], Number(m[2]), Number(m[3]), Number(m[4])])
    for (const m of text.matchAll(/\b(?:w\.)?choice\((f?)"([\w.{}]+)", ([\w"]+), \(([^)]*)\)\)/g)) {
      if (m[1]) {
        // approval.py's policy(): approvals.{kind} for the kinds that don't return before it.
        const kinds = pyTuple(text.match(/^KINDS = \(([^)]*)\)/m)?.[1] ?? '').filter(k => k !== 'reply' && k !== 'deploy')
        for (const k of kinds) out.push([name, 'choice', m[2].replace('{kind}', k), pyValue(m[3]), pyTuple(m[4])])
      } else out.push([name, 'choice', m[2], pyValue(m[3]), pyTuple(m[4])])
    }
  }
  return out
}

test('the Settings keys Python reads are these', () => {
  assert.deepEqual(
    pythonReads().map(r => r.slice(0, 3).join(' ')),
    [
      'watch_pr.py number prBabysit.interval',
      'watch_pr.py number prBabysit.stuckAfter',
      'watch_pr.py number prBabysit.errorAfter',
      'watch_pr.py choice prBabysit.autoFix',
      'watch_pr.py choice prBabysit.autoRebase',
      'watch_pr.py choice approvals.reply',
      'watch_pr.py choice prBabysit.notifyStage',
      'approval.py choice approvals.reply',
      'approval.py choice approvals.push',
      'approval.py choice approvals.retry',
      'approval.py choice approvals.manual',
      'approval.py choice approvals.move',
      'watch_logs.py number logger.traceLines',
      'watch_logs.py number logger.lineChars',
      'watch_logs.py number logger.floodLimit',
      'watch_logs.py number logger.dedup',
      'watch_pipeline.py number prBabysit.errorAfter',
    ],
  )
})

test('each key Python reads has the same default and range or choices in settings.ts', () => {
  for (const [file, kind, key, def, a, b] of pythonReads()) {
    const r = settings.row(key)
    assert.ok(r, `${file} reads ${key}, which settings.ts doesn't have`)
    assert.deepEqual(r.default, def, `${file}: ${key}'s default`)
    if (kind === 'number') {
      assert.equal(r.type, 'number', key)
      assert.deepEqual([r.min, r.max], [a, b], `${file}: ${key}'s range`)
    } else if (r.type === 'bool') assert.deepEqual(a, [true, false], key)
    else {
      assert.equal(r.type, 'choice', key)
      assert.deepEqual(new Set(r.choices.map(c => c.value)), new Set(a), `${file}: ${key}'s choices`)
    }
  }
})

const pyRead = (box, module, expr) => {
  const dir = module === 'watch_logs' ? LOGGER : SCRIPTS
  const r = spawnSync('python3', ['-I', '-c', `import sys, json; sys.path.insert(0, ${JSON.stringify(dir)}); import ${module} as m; print(json.dumps(${expr}))`], { env: box.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}
const nodeGet = (box, key) => nodeJson(box, `const s = await import(${JSON.stringify(join(CONF, 'settings/settings.ts'))}); console.log(JSON.stringify(s.get(${JSON.stringify(key)})))`)

test('Python and Node read the same file differently where their checks differ', { skip: skipPython }, () => {
  const box = sandbox('contract-py')
  try {
    const both = (key, value, expr, module = 'watch_pr') => {
      box.settings({ [key]: value })
      return { node: nodeGet(box, key), python: pyRead(box, module, expr) }
    }
    const interval = 'm.setting("prBabysit.interval", 60, 15, 600)'
    assert.deepEqual(both('prBabysit.interval', 90, interval), { node: 90, python: 90 })
    assert.deepEqual(both('prBabysit.interval', 900, interval), { node: 60, python: 60 })
    assert.deepEqual(both('prBabysit.interval', true, interval), { node: 60, python: 60 })
    assert.deepEqual(both('prBabysit.interval', '90', interval), { node: 60, python: 60 })
    // watch_pr takes what Settings shows: any finite number in range.
    assert.deepEqual(both('prBabysit.interval', 60.5, interval), { node: 60.5, python: 60.5 })
    // Neither checks the step (15 s in Settings), so 61 reads as 61 in both.
    assert.deepEqual(both('prBabysit.interval', 61, interval), { node: 61, python: 61 })
    // watch_logs takes what Settings shows: any finite number in range, never a bool.
    const dedup = 'm.setting("logger.dedup", 120, 0, 3600)'
    assert.deepEqual(both('logger.dedup', 45.5, dedup, 'watch_logs'), { node: 45.5, python: 45.5 })
    assert.deepEqual(both('logger.dedup', 1, dedup, 'watch_logs'), { node: 1, python: 1 })
    assert.deepEqual(both('logger.dedup', true, dedup, 'watch_logs'), { node: 120, python: 120 })
    assert.deepEqual(both('logger.dedup', false, dedup, 'watch_logs'), { node: 120, python: 120 })
    assert.deepEqual(both('logger.dedup', 3600.5, dedup, 'watch_logs'), { node: 120, python: 120 })
    // A number is never a bool, as with Node's ===: both read the default.
    const autoFix = 'm.choice("prBabysit.autoFix", True, (True, False))'
    assert.deepEqual(both('prBabysit.autoFix', 0, autoFix), { node: true, python: true })
    assert.deepEqual(both('prBabysit.autoFix', false, autoFix), { node: false, python: false })
    const stage = 'm.choice("prBabysit.notifyStage", False, (True, False))'
    assert.deepEqual(both('prBabysit.notifyStage', 1, stage), { node: false, python: false })
    assert.deepEqual(both('approvals.retry', 'auto', 'm.choice("approvals.retry", "ask", ("ask", "auto"))'), { node: 'auto', python: 'auto' })
    assert.deepEqual(both('approvals.retry', 'yes', 'm.choice("approvals.retry", "ask", ("ask", "auto"))'), { node: 'ask', python: 'ask' })
    box.write(box.env.AGENT_HUB_SETTINGS, '{ broken')
    assert.deepEqual({ node: nodeGet(box, 'prBabysit.interval'), python: pyRead(box, 'watch_pr', interval) }, { node: 60, python: 60 })
  } finally {
    box.cleanup()
  }
})
