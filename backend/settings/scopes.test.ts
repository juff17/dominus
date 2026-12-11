import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF } from '../core/paths.ts'
import { GITHUB_GRANTS, GITLAB_SCOPES, JIRA_SCOPES, JIRA_TOKEN_PAGE, loginCommand } from './scopes.ts'

const root = join(CONF, '..')
const readme = readFileSync(join(root, 'README.md'), 'utf8')
const tokens = readme.slice(readme.indexOf('## Tokens'), readme.indexOf('\n## ', readme.indexOf('## Tokens') + 1))
const scopesIn = (text: string): string[] => [...text.matchAll(/\b(?:read|write):[a-z.:-]+(?=[\s`|)]|$)/gm)].map(m => m[0]).filter(x => x.includes('jira'))

test('README › Tokens lists exactly the Jira scopes the walkthrough and Settings show', () => {
  assert.deepEqual([...new Set(scopesIn(tokens))].sort(), JIRA_SCOPES.map(s => s.scope).sort())
  assert.ok(tokens.includes(JIRA_TOKEN_PAGE))
})

test('.env.example lists the same Jira scopes', () => {
  const example = readFileSync(join(root, '.env.example'), 'utf8')
  assert.deepEqual([...new Set(scopesIn(example))].sort(), JIRA_SCOPES.map(s => s.scope).sort())
})

test('README › Tokens has the same GitHub and GitLab permissions', () => {
  for (const g of GITHUB_GRANTS) assert.ok(tokens.includes(`| ${g.feature} | ${g.fineGrained} | ${g.classic} |`), g.feature)
  for (const s of GITLAB_SCOPES) assert.ok(tokens.includes(`\`${s.scope}\``), s.scope)
  assert.ok(tokens.includes(loginCommand('gh', 'github.com')))
  assert.ok(tokens.includes(loginCommand('glab', 'gitlab.com')))
})

test('the login command names the host only when it is not the default one', () => {
  assert.equal(loginCommand('gh', 'github.com'), 'gh auth login')
  assert.equal(loginCommand('gh', 'ghe.acme.test'), 'gh auth login --hostname ghe.acme.test')
  assert.equal(loginCommand('glab', 'gitlab.com'), 'glab auth login --use-keyring')
  assert.equal(loginCommand('glab', 'git.acme.test'), 'glab auth login --use-keyring --hostname git.acme.test')
})
