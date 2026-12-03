// What the Python-and-Node contract tests share: a sandbox whose gh and glab
// are the fake forge (hub-plugin's fixture), pr-babysit's scripts run in it,
// a repo approval.py can push from, and the tray's view of what they wrote.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { CONF, REPO, sandbox } from '../../harness.mjs'
import { SCRIPTS, nodeJson, stubDir } from './lib.mjs'

export const URL = 'https://github.com/u/gad/pull/91'
export const GL_URL = 'https://gitlab.com/g/proj/-/merge_requests/5'

// A sandbox where gh and glab are the fake forge, and python runs pr-babysit's scripts.
export function forgeBox(name) {
  const box = sandbox(name)
  const bin = stubDir(box)
  for (const cli of ['gh', 'glab']) writeFileSync(join(bin, cli), `#!/bin/sh\nexec python3 -I ${JSON.stringify(join(REPO, 'hub-plugin/tests/fixtures/pr_babysit/fake_gh_argv.py'))} "$@"\n`, { mode: 0o755 })
  Object.assign(box.env, {
    FAKE_LOG: join(box.root, 'forge.log'),
    FAKE_REPLIES: join(box.root, 'replies.json'),
    CLAUDE_CODE_SESSION_ID: 'claude-1',
    TMUX_PANE: '%7',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@t',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@t',
    GIT_CONFIG_NOSYSTEM: '1',
  })
  return box
}
export const py = (box, script, ...args) => spawnSync('python3', ['-I', join(SCRIPTS, script), ...args], { env: box.env, encoding: 'utf8', cwd: box.home })
export const git = (box, cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { env: box.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

// approval_test.py's repo(): a bare remote with feat, and a clone on babysit/91 two commits past it.
export function repo(box) {
  const remote = join(box.root, 'remote.git')
  const clone = join(box.root, 'clone')
  git(box, box.root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(box, box.root, 'clone', '-q', remote, clone)
  writeFileSync(join(clone, 'cache.py'), 'ttl = 300\n')
  git(box, clone, 'add', '.')
  git(box, clone, 'commit', '-qm', 'base')
  git(box, clone, 'push', '-q', 'origin', 'HEAD:feat')
  const lease = git(box, clone, 'rev-parse', 'HEAD')
  git(box, clone, 'checkout', '-qb', 'babysit/91')
  for (const [i, text] of ['ttl = 300\nvalid = True\n', 'cache_ttl_seconds = 300\nvalid = True\n'].entries()) {
    writeFileSync(join(clone, 'cache.py'), text)
    git(box, clone, 'commit', '-qam', `fix ${i}`)
  }
  const r = py(box, 'watch_pr.py', URL, '--session', 's1', '--set', `lease_sha=${lease}`, '--set', `worktree=${clone}`, '--set', 'branch=feat', '--set', 'remote=origin')
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return clone
}

export const proposed = r => {
  const m = r.stdout.match(/^\[(proposed|failed|auto)\] (\S+) /m)
  assert.ok(m, `approval.py said: ${r.stdout}${r.stderr}`)
  return m[2]
}

export const AGENT = { id: 'claude-1', title: 'babysit', repo: 'gad', worktree: '', kind: 'tab', pane: { pane: '%7', tab: 2, win: 3 }, monitors: [], state: 'idle' }
export const trayProbe = (box, extra = '') =>
  nodeJson(
    box,
    `const t = { ...(await import(${JSON.stringify(join(CONF, 'agents/proposals.ts'))})), ...(await import(${JSON.stringify(join(CONF, 'services/inbox/items.ts'))})), ...(await import(${JSON.stringify(join(CONF, 'services/inbox/links.ts'))})) }
const approvals = t.readApprovals()
const out = t.trayItems([${JSON.stringify(AGENT)}], new Set(), new Set(), [], approvals)
console.log(JSON.stringify({ approvals, items: out.items.map(({ since, age, ...it }) => it), counts: out.counts, links: approvals.map(t.proposalLink) ${extra} }))`,
  )
