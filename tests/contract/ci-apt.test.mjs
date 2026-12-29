import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'

import { REPO } from '../harness.mjs'

const MIRRORS = 'http://near.test/ubuntu/\tpriority:1\nhttps://far.test/ubuntu/\tpriority:2\n'
const APT = `#!/usr/bin/env bash
echo "$*" >>"$FAKE/calls"
near=$(grep -c priority:1 "$APT_MIRRORS")
case " $* " in
  *" --print-uris "*) echo "Reading lists in $RANDOM ms"; cat "$FAKE/uris"; exit 0 ;;
  *" update "*) [[ $near == 1 && $SLOW == update ]] && exec sleep 30 ;;
  *" --download-only "*)
    ls "$APT_ARCHIVES" >"$FAKE/had"
    [[ $SLOW == always ]] && exit 100
    [[ $near == 1 && $SLOW == download ]] && exec sleep 30
    echo new >"$APT_ARCHIVES/shell_2.deb" ;;
  *" autoclean "*) rm -f "$APT_ARCHIVES/shell_1.deb" ;;
esac
exit 0
`

function runner(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-apt-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const d of ['bin', 'archives', 'debs']) mkdirSync(join(dir, d))
  const file = name => join(dir, name)
  for (const [name, text] of Object.entries({ 'apt-get': APT, sudo: '#!/usr/bin/env bash\nexec "$@"\n' })) {
    writeFileSync(file(`bin/${name}`), text)
    chmodSync(file(`bin/${name}`), 0o755)
  }
  writeFileSync(file('mirrors'), MIRRORS)
  writeFileSync(file('uris'), "'http://near.test/shell_2.deb' shell_2.deb 9 SHA256:aa\n")
  const run = (args, extra = {}) => {
    writeFileSync(file('calls'), '')
    writeFileSync(file('output'), '')
    const env = { ...process.env, PATH: `${file('bin')}:${process.env.PATH}`, FAKE: dir, SLOW: '', APT_MIRRORS: file('mirrors'), APT_ARCHIVES: file('archives'), APT_DEBS: file('debs'), RUNNER_TEMP: dir, GITHUB_OUTPUT: file('output'), APT_KEEP: '', ...extra }
    const r = spawnSync(join(REPO, 'scripts/ci-apt.sh'), args, { env, encoding: 'utf8' })
    return { status: r.status, out: r.stdout, calls: readFileSync(file('calls'), 'utf8').trim().split('\n'), output: readFileSync(file('output'), 'utf8').trim() }
  }
  return { file, run }
}

test('a mirror that answers in time is kept, and the packages install after the lists are refreshed', t => {
  const { file, run } = runner(t)
  const r = run(['install', 'shell'])
  assert.equal(r.status, 0)
  assert.deepEqual(r.calls, ['update', 'install -y --download-only shell', 'install -y shell'])
  assert.equal(readFileSync(file('mirrors'), 'utf8'), MIRRORS)
  assert.deepEqual(readdirSync(file('debs')), [])
})

test('a slow mirror is dropped, for the lists and for the packages, and the job says so', t => {
  const download = 'install -y --download-only shell'
  const after = { update: ['update', 'update', download, 'install -y shell'], download: ['update', download, 'update', download, 'install -y shell'] }
  for (const [slow, calls] of Object.entries(after)) {
    const { file, run } = runner(t)
    const r = run(['install', 'shell'], { SLOW: slow, [`APT_${slow.toUpperCase()}_LIMIT`]: '1' })
    assert.equal(r.status, 0)
    assert.match(r.out, /^::warning::apt-get was too slow, using the next mirror$/m)
    assert.equal(readFileSync(file('mirrors'), 'utf8'), 'https://far.test/ubuntu/\tpriority:2\n')
    assert.deepEqual(r.calls, calls)
  }
})

test('the only mirror is kept and tried again', t => {
  const { file, run } = runner(t)
  const only = 'http://near.test/ubuntu/\tpriority:1\n'
  writeFileSync(file('mirrors'), only)
  const r = run(['install', 'shell'], { SLOW: 'always' })
  assert.notEqual(r.status, 0)
  assert.match(r.out, /^::warning::apt-get failed with exit 100, trying again$/m)
  assert.equal(readFileSync(file('mirrors'), 'utf8'), only)
})

test('a second slow mirror in one job is dropped too', t => {
  const { file, run } = runner(t)
  const last = 'https://last.test/ubuntu/\tpriority:3\n'
  writeFileSync(file('mirrors'), MIRRORS + last)
  assert.equal(run(['key', 'shell'], { SLOW: 'update', APT_UPDATE_LIMIT: '1' }).status, 0)
  run(['install', 'shell'], { SLOW: 'always' })
  assert.equal(readFileSync(file('mirrors'), 'utf8'), last)
})

test('a download that fails on every mirror fails the job before anything installs', t => {
  const { run } = runner(t)
  const r = run(['install', 'shell'], { SLOW: 'always' })
  assert.notEqual(r.status, 0)
  assert.equal(r.calls.includes('install -y shell'), false)
})

test('the key changes only with the packages to download, and the install after it reuses the lists', t => {
  const { file, run } = runner(t)
  const { calls, output: first } = run(['key', 'shell'])
  assert.equal(calls[0], 'update')
  assert.match(first, /^key=[0-9a-f]{32}$/)
  assert.equal(run(['key', 'shell']).output, first)
  assert.equal(run(['install', 'shell']).calls.includes('update'), false)
  writeFileSync(file('uris'), "'http://near.test/shell_3.deb' shell_3.deb 9 SHA256:bb\n")
  assert.notEqual(run(['key', 'shell']).output, first)
})

test('kept packages go back to apt before the download, and versions apt no longer offers are dropped', t => {
  const { file, run } = runner(t)
  writeFileSync(file('debs/shell_1.deb'), 'old')
  writeFileSync(file('debs/lib_1.deb'), 'lib')
  assert.equal(run(['install', 'shell'], { APT_KEEP: '1' }).status, 0)
  assert.deepEqual(readdirSync(file('debs')).sort(), ['lib_1.deb', 'shell_2.deb'])
  assert.deepEqual(readFileSync(file('had'), 'utf8').trim().split('\n'), ['lib_1.deb', 'shell_1.deb'])
})

test('every CI job installs Ubuntu packages through ci-apt.sh', () => {
  const { jobs } = parse(readFileSync(join(REPO, '.github/workflows/tests.yml'), 'utf8'))
  const runs = Object.entries(jobs).flatMap(([name, job]) => job.steps.map(s => ({ name, run: s.run ?? '' })))
  assert.ok(runs.some(r => r.run.includes('ci-apt.sh install')), 'no job installs apt packages, so this check checks nothing')
  for (const r of runs) assert.doesNotMatch(r.run, /\bapt(-get)? /, `${r.name}: Install with ./scripts/ci-apt.sh install <packages>. It refreshes the lists first, since stale ones name versions the mirror no longer has, and leaves a slow mirror.`)
})

test('the window jobs cache the folder ci-apt.sh keeps packages in, under the key it works out', () => {
  const { steps, env } = parse(readFileSync(join(REPO, '.github/workflows/tests.yml'), 'utf8')).jobs.windows
  const key = steps.findIndex(s => s.run === './scripts/ci-apt.sh key $PACKAGES')
  const cache = steps.findIndex(s => s.uses?.startsWith('actions/cache@'))
  const install = steps.findIndex(s => s.run === './scripts/ci-apt.sh install $PACKAGES')
  assert.ok(key >= 0 && key < cache && cache < install, 'Work out the key, restore the cache, then install')
  assert.ok(env.PACKAGES.includes('${{ matrix.package }}'))
  assert.ok(steps[cache].with.key.endsWith(`\${{ steps.${steps[key].id}.outputs.key }}`))
  assert.equal(steps[install].env.APT_KEEP, '1')
  const kept = readFileSync(join(REPO, 'scripts/ci-apt.sh'), 'utf8').match(/^debs=\$\{APT_DEBS:-\$HOME\/(.+)\}$/m)?.[1]
  assert.equal(steps[cache].with.path, `~/${kept}`)
})
