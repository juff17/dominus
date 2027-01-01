import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const INSTALL_SH = readFileSync(join(ROOT, 'install.sh'), 'utf8')
const FN = INSTALL_SH.slice(INSTALL_SH.indexOf('install_agy_plugin() {'), INSTALL_SH.indexOf('\nofficial=0'))

function runInstall(marketDir: string, outDir: string) {
  const bin = join(outDir, 'bin')
  const log = join(outDir, 'calls.jsonl')
  const copied = join(outDir, 'installed')
  writeFileSync(
    join(outDir, 'run.sh'),
    `set -euo pipefail
MARKET_DIR=${JSON.stringify(marketDir)}
agy_cmd() { echo ${JSON.stringify(join(bin, 'agy'))}; }
${FN}
install_agy_plugin
`,
  )
  spawnSync('mkdir', ['-p', bin])
  const agy = join(bin, 'agy')
  writeFileSync(
    agy,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
if [[ $1 == plugin && $2 == install ]]; then
  cp -R "$3" ${JSON.stringify(copied)}
fi
`,
  )
  chmodSync(agy, 0o755)
  const r = spawnSync('bash', [join(outDir, 'run.sh')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const calls = readFileSync(log, 'utf8').trim().split('\n')
  return { calls, copied }
}

test('install_agy_plugin stages dominus skills and references with no external symlinks, installs, enables, and cleans up', t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-plugin-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { calls, copied } = runInstall(ROOT, dir)
  assert.equal(calls.length, 2)
  assert.match(calls[0], /^plugin install .+dominus-agy\./)
  assert.equal(calls[1], 'plugin enable dominus')
  const stage = calls[0].split(' ').at(-1) ?? ''
  assert.equal(existsSync(stage), false, 'temporary stage folder is removed')
  const expectedSkills = readdirSync(join(ROOT, 'plugins', 'dominus', 'skills')).sort()
  assert.deepEqual(readdirSync(join(copied, 'skills')).sort(), expectedSkills)
  const expectedRefs = readdirSync(join(ROOT, 'plugins', 'dominus', 'references')).sort()
  assert.deepEqual(readdirSync(join(copied, 'references')).sort(), expectedRefs)
  assert.equal(existsSync(join(copied, 'plugin.json')), true)
  assert.equal(existsSync(join(copied, 'mcp_config.json')), true)
  assert.equal(existsSync(join(copied, 'hooks.json')), true)
  const rules = readFileSync(join(copied, 'rules', 'AGENTS.md'), 'utf8')
  assert.match(rules, /\$\{CLAUDE_PLUGIN_ROOT\}/)
  assert.match(rules, /mcp__plugin_dominus_dominus__/)
})
