import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { dir } from '../contract.ts'
import { images } from './shared.ts'
import { ROLE_LINE } from './ticket.ts'

test('the images line stays on one line, because a tab agent’s command is typed into a shell', () => {
  assert.doesNotMatch(images('/tmp/images/agent/1.png, /tmp/images/agent/2.png'), /[\r\n]/, 'Keep the images line on one line, because a tab agent’s command is typed into a shell.')
})

test('the reviewer’s role line names the runs folder, because the hub refuses screenshots from anywhere else', () => {
  const runs = `${join(dir('state', { HOME: '~' }), 'runs')}/`
  assert.ok(ROLE_LINE.review.includes(runs), `ROLE_LINE.review names the runs folder (${runs}), because the hub refuses screenshots from anywhere else.`)
})

test('the reviewer’s role line says where proof goes, because a skill of the user’s own is told only here', () => {
  for (const name of ['get_settings', 'tickets.review.proof', 'propose_jira', 'propose_general_comment', 'When every test passes, and never with --feedback', 'naming the commit you tested', '![caption](file name)', 'GitHub takes no pictures from the user on that repo', "Skip a place that doesn't exist"]) assert.ok(ROLE_LINE.review.includes(name), `ROLE_LINE.review says “${name}”, because a skill of the user’s own learns where proof goes only from it.`)
})
