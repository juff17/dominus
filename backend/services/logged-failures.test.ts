import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, test } from 'node:test'

import { orphanSweeper } from '../agents/orphans.ts'
import { roleOfFlags } from '../agents/roles.ts'
import { realHost } from '../agents/sandbox-host.ts'
import { mainCheckoutOf } from '../agents/sandbox.ts'
import { splitUrl } from '../core/forge.ts'
import { logger } from '../core/log.ts'
import { realOf } from '../core/paths.ts'
import { ofProcess } from '../core/procfs.ts'
import { isDir, reposUnder } from '../core/repos.ts'
import { defaultAppName } from '../core/windows.ts'
import { closesDir, closing } from './diagrams.ts'
import { forgetContexts, onePod } from './logs/kube.ts'
import { babysitNotes } from './merge-cleanup.ts'
import { gitConfigOf, repoRootOf } from './monitors/checkout.ts'
import { takeLock as takeWatch } from './watchers/pr-lock.ts'
import { lockHeld, stateFiles, takeLock } from './watchers/shared.ts'
import { PROJECT } from '../../tests/fixtures/names.ts'

let root: string
const was = { AGENT_HUB_LOG_DIR: process.env.AGENT_HUB_LOG_DIR, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME }
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'logged-'))
  process.env.AGENT_HUB_LOG_DIR = join(root, 'logs')
  process.env.XDG_CACHE_HOME = join(root, 'cache')
})
afterEach(() => {
  for (const [k, v] of Object.entries(was)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(root, { recursive: true, force: true })
})

const logged = (): string => {
  const dir = join(root, 'logs')
  return existsSync(dir) ? readdirSync(dir).map(f => readFileSync(join(dir, f), 'utf8')).join('') : ''
}
const plain = (name: string, text = ''): string => {
  const path = join(root, name)
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
  return path
}
const loop = (name: string): string => {
  const path = join(root, name)
  symlinkSync(path, path)
  return path
}
const PR = { host: 'github.com', repo: PROJECT, number: 7 }
const appName = (home: string) => defaultAppName('inode/directory', { HOME: home, XDG_DATA_DIRS: '/none' }, async () => ({ ok: true, out: 'files.desktop\n', err: '', exit: 0 }))

test('a link or a diagram close with a broken % escape is logged, and the rest still counts', () => {
  assert.deepEqual(splitUrl('https://broken.example.com/a/%E0'), ['broken.example.com', 'a/%E0'])
  assert.match(logged(), /WARN forge: link not decoded \{"host":"broken.example.com","err":"URI malformed"/)
  const pane = join(root, 'pane.json')
  mkdirSync(closesDir(pane), { recursive: true })
  for (const name of ['one', '%E0']) writeFileSync(join(closesDir(pane), name), '')
  assert.deepEqual([...closing(pane)], ['one'])
  assert.match(logged(), /WARN dominusd: diagram close unreadable \{"path":"[^"]+%E0","err":"URI malformed"/)
})

test('files and folders that aren’t there log nothing', async () => {
  const none = join(root, 'none')
  assert.equal(realOf(none), none)
  assert.equal(isDir(none), false)
  assert.deepEqual(reposUnder(none), [])
  assert.equal(lockHeld(none), false)
  assert.deepEqual(stateFiles(join(none, 'pr')), [])
  assert.deepEqual(babysitNotes(PR), [])
  assert.equal(realHost().read(none), '')
  assert.equal(gitConfigOf(root), null)
  assert.equal(repoRootOf(root), null)
  assert.equal(mainCheckoutOf(root), null)
  assert.equal(await appName(root), '')
  assert.equal(ofProcess(999_999_999, pid => readFileSync(`/proc/${pid}/stat`)), undefined)
  assert.equal(logged(), '')
})

test('a repo is found without a word about its .git being a folder', () => {
  mkdirSync(join(root, 'repo', '.git'), { recursive: true })
  assert.equal(repoRootOf(join(root, 'repo')), join(root, 'repo'))
  assert.equal(logged(), '')
})

const FAILURES: [string, RegExp, () => unknown][] = [
  ['a path that can’t be resolved', /WARN paths: path not resolved/, () => realOf(loop('a'))],
  ['a folder that can’t be looked at', /WARN folders: folder unreadable/, () => isDir(loop('b'))],
  ['a folder left out of the search for repos', /WARN folders: folder skipped in the search for repos/, () => reposUnder(plain('c'))],
  ['a lock that can’t be read', /WARN watch_state: lock unreadable/, () => lockHeld(loop('d'))],
  ['watch states that can’t be listed', /WARN watch_state: watch states unreadable/, () => stateFiles(join(plain('e'), 'pr'))],
  ['babysit notes that can’t be listed', /WARN monitors: babysit notes unreadable/, () => (plain('cache/pr-babysit'), babysitNotes(PR))],
  ['a sandbox file that can’t be read', /WARN sandbox: sandbox file unreadable/, () => realHost().read(loop('f'))],
  ['an app entry that can’t be read', /WARN desktop: app entry unreadable/, () => (mkdirSync(join(root, '.local/share/applications/files.desktop'), { recursive: true }), appName(root))],
  ['launch settings that aren’t JSON, without quoting them', /WARN watch: launch settings not JSON \{"err":"SyntaxError"/, () => roleOfFlags(['--settings', '{secret'])],
  ['a process that can’t be read', /WARN watch: process unreadable/, () => ofProcess(1, () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })],
]
for (const [what, line, run] of FAILURES) {
  test(`${what} is logged`, async () => {
    await run()
    assert.match(logged(), line)
  })
}

test('an unreadable sessions folder stops the orphan sweep, and the log says so', async () => {
  await orphanSweeper({ dir: join(root, 'approvals'), sessionsDir: plain('sessions') }).sweep(new Set(), Date.now())
  assert.match(logged(), /WARN watch: sessions folder unreadable, so no orphans are swept/)
})

test('a lock that can’t be released is logged', () => {
  const held = takeLock(join(root, 'locks', 'a.lock'))
  assert.ok(held)
  rmSync(join(root, 'locks'), { recursive: true })
  plain('locks')
  held.release()
  assert.match(logged(), /WARN watch_state: lock not released/)
})

test('a broken lock holder is logged, and the lock stays with whoever has it', async () => {
  const base = join(root, 'pr')
  const held = takeLock(`${base}.lock`)
  assert.ok(held)
  plain('pr.lock-holder', 'not json')
  assert.equal(await takeWatch(base, 's1'), null)
  assert.match(logged(), /WARN watch_pr: lock holder unreadable/)
  held.release()
})

test('a cleanup that fails as a watcher exits is logged, and the rest still run', () => {
  const shared = JSON.stringify(join(import.meta.dirname, 'watchers', 'shared.ts'))
  const code = `const { onExit } = await import(${shared}); onExit(() => process.stdout.write('ran')); onExit(() => { throw new Error('stuck') })`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, 'ran', ''])
  assert.match(logged(), /WARN watch_state: exit cleanup failed \{"err":"stuck"/)
})

test('a pod looked for beside its siblings says in the log why they couldn’t be listed', async () => {
  forgetContexts()
  const api = JSON.stringify({ kind: 'Deployment', metadata: { name: 'api' }, spec: { selector: { matchLabels: { app: 'api' } } } })
  const run = async (args: string[]) => (args.some(x => x.startsWith('--selector=')) ? { ok: false, out: '', err: 'Forbidden: no list', exit: 1 } : { ok: true, out: args.includes('pods') ? '' : api, err: '', exit: 0 })
  const w = { run, now: Date.now, log: logger('logs'), kubeconfig: () => '', contexts: () => [] }
  await assert.rejects(onePod(w, 'dev', 'shop', 'api-1', 'api'), /dev has no pod api-1 in shop/)
  assert.match(logged(), /WARN logs: pods beside a missing one not listed \{.*Forbidden/)
})
