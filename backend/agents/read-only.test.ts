import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withoutWrites } from './read-only.ts'
import { sharedSettings } from './shared-settings.ts'

const base = sharedSettings('/hub')
const ro = withoutWrites(base)

test('no file tool, commit or push, whatever the shared settings allow', () => {
  const deny = ro.permissions?.deny ?? []
  for (const rule of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash(git commit*)', 'Bash(git push*)', 'Bash(git checkout*)', 'Bash(gh pr checkout*)', 'Bash(glab mr note*)', 'Bash(gh api *-X*)', 'mcp__github__*'])
    assert.ok(deny.includes(rule), rule)
  assert.deepEqual(
    ro.permissions?.allow?.filter(r => /^(Edit|Write)|git (commit|push)|pr create|mr create/.test(r)),
    [],
    'no allow left that a deny would have to beat',
  )
  assert.ok(ro.permissions?.allow?.includes('Read'), 'reads stay allowed')
  assert.equal(ro.env?.DOMINUS_READ_ONLY, '1')
})

test('a read-only agent can’t print a login or merge and delete through another MCP server', () => {
  for (const rule of ['Bash(gh auth token*)', 'Bash(gh auth status*)', 'Bash(glab auth status*)', 'mcp__*__merge_*', 'mcp__*__delete_*', 'mcp__*__push_files', 'mcp__*__create_or_update_file'])
    assert.ok(ro.permissions?.deny?.includes(rule), rule)
})

test('a read-only agent can’t read a deployed environment’s secrets', () => {
  for (const name of ['production', 'prod', 'staging', 'stage']) assert.ok(ro.permissions?.deny?.includes(`Read(**/.env.${name})`), name)
})

test('the shared settings’ own denies all stay', () => {
  for (const rule of base.permissions?.deny ?? []) assert.ok(ro.permissions?.deny?.includes(rule), rule)
})
