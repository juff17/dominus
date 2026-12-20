import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GITHUB_GRANTS, GITLAB_SCOPES } from '../../backend/settings/scopes.ts'
import { checkLogins, loginLines } from './logins.ts'

const text = (lines: ReturnType<typeof loginLines>) => lines.map(l => `${l.text} ${l.dim ?? ''}`).join('\n')

test('with no hosts in Settings › GitHub or GitLab it checks github.com and gitlab.com', () => {
  const asked: string[] = []
  const found = checkLogins({ gh: [], glab: [] }, { onPath: () => true, loggedIn: (cli, host) => (asked.push(`${cli} ${host}`), true) })
  assert.deepEqual(asked, ['gh github.com', 'glab gitlab.com'])
  assert.ok(found.every(c => c.hosts.every(h => h.isLoggedIn)))
})

test('each listed host is checked, and a missing CLI is never asked about its login', () => {
  const asked: string[] = []
  const found = checkLogins({ gh: ['github.com', 'ghe.acme.test'], glab: ['gitlab.acme.test'] }, { onPath: cmd => cmd === 'glab', loggedIn: (cli, host) => (asked.push(`${cli} ${host}`), false) })
  assert.deepEqual(asked, ['glab gitlab.acme.test'])
  assert.equal(found[0].isInstalled, false)
  assert.deepEqual(found[0].hosts.map(h => h.host), ['github.com', 'ghe.acme.test'])
})

test('gh missing: names the problem, how to install, the login per host and the GitHub scopes', () => {
  const found = checkLogins({ gh: ['github.com', 'ghe.acme.test'], glab: [] }, { onPath: cmd => cmd !== 'gh', loggedIn: () => true })
  const t = text(loginLines(found, {}))
  assert.match(t, /gh isn't installed/)
  assert.match(t, /Install gh:/)
  assert.match(t, /then gh auth login\s*\n/)
  assert.match(t, /gh auth login --hostname ghe\.acme\.test/)
  for (const g of GITHUB_GRANTS) assert.ok(t.includes(g.fineGrained), g.fineGrained)
  assert.match(t, /classic token \(repo, read:org\)/)
  assert.doesNotMatch(t, /GitLab token:/, 'glab is fine, so no GitLab scopes')
})

test('glab installed but not logged in: the keyring login, the GitLab scopes, and the install goes on', () => {
  const found = checkLogins({ gh: [], glab: ['gitlab.acme.test'] }, { onPath: () => true, loggedIn: cli => cli === 'gh' })
  const t = text(loginLines(found, {}))
  assert.match(t, /not logged in: glab auth login --use-keyring --hostname gitlab\.acme\.test/)
  for (const s of GITLAB_SCOPES) assert.ok(t.includes(s.scope))
  assert.match(t, /write_repository isn’t needed/)
  assert.match(t, /don't stop the install/)
})

test('an exported token is warned about by name, never by value', () => {
  const found = checkLogins({ gh: [], glab: [] }, { onPath: () => true, loggedIn: () => true })
  const t = text(loginLines(found, { GH_TOKEN: 'ghp_secretvalue', GITLAB_TOKEN: 'glpat-secret', GITHUB_TOKEN: '' }))
  assert.match(t, /GH_TOKEN, GITLAB_TOKEN are exported/)
  assert.doesNotMatch(t, /secret/)
  assert.doesNotMatch(text(loginLines(found, {})), /exported/)
})

test('a forge turned off in Settings is neither checked nor shown', () => {
  const asked: string[] = []
  const found = checkLogins({ gh: ['github.com'] }, { onPath: cmd => cmd !== 'glab', loggedIn: (cli, host) => (asked.push(`${cli} ${host}`), false) })
  assert.deepEqual(asked, ['gh github.com'])
  const t = text(loginLines(found, {}))
  assert.match(t, /^GitHub logins gh, for Monitors/)
  assert.doesNotMatch(t, /glab|GitLab/)
  assert.match(t, /the Log in button in Settings › GitHub\.\s*$/)
})

test('with both forges off there is no logins section, unless a token is exported', () => {
  assert.deepEqual(loginLines([], {}), [])
  assert.match(text(loginLines([], { GITLAB_TOKEN: 'glpat-secret' })), /GITLAB_TOKEN is exported/)
})
