import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { dir } from '../contract.ts'
import { images } from './shared.ts'
import { ROLE_LINE } from './ticket.ts'

test('the images line stays on one line, because a tab agent’s command is typed into a shell', () => {
  assert.doesNotMatch(images('/tmp/images/agent/1.png, /tmp/images/agent/2.png'), /[\r\n]/, 'Keep the images line on one line, because a tab agent’s command is typed into a shell.')
})

test('the reviewer’s role line names the runs folder, because propose_jira refuses screenshots from anywhere else', () => {
  const runs = `${join(dir('state', { HOME: '~' }), 'runs')}/`
  assert.ok(ROLE_LINE.review.includes(runs), `ROLE_LINE.review names the runs folder (${runs}), because propose_jira refuses screenshots from anywhere else.`)
})
