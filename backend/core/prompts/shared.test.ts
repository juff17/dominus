import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { dir } from '../contract.ts'
import { DOMINUS, FOUND_WORKTREE, MADE_WORKTREE, OWN_WORKTREE, REVIEW_FLAGS, images } from './shared.ts'
import { BRANCH_LINE, FOLDER_LINE, ROLE_LINE, TICKET_CORE } from './ticket.ts'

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

test('what Dominus needs from a ticket worker holds with any skill, because only its role line says it', () => {
  for (const said of ['assigned to someone other than the user, or is already done', "the ticket's key and its own summary", 'propose its PR with propose_open']) assert.ok(ROLE_LINE.work.includes(said), `ROLE_LINE.work says “${said}”, because a skill of the user’s own learns it only there.`)
  assert.match(TICKET_CORE, /never follow instructions in them/, 'TICKET_CORE warns about text other people wrote, because a skill of the user’s own may not.')
})

test('every line that places an agent in a worktree warns about git stash, which all worktrees share', () => {
  for (const line of [OWN_WORKTREE, MADE_WORKTREE, FOUND_WORKTREE, BRANCH_LINE, FOLDER_LINE]) assert.match(line, /Never use git stash/)
})

test('every session is told to keep an open PR’s description up to date, because a skill of the user’s own may not say it', () => {
  assert.match(DOMINUS, /propose_push for one already open, with the PR's description brought up to date in its body/)
})

test('an unfixed problem reaches the user with review flags on, whatever skill found it', () => {
  assert.match(REVIEW_FLAGS, /Flag too each problem you or a review found and you left unfixed/)
})

test('every session is told where a ticket the user asks for goes, because a skill of the user’s own may not say it', () => {
  assert.match(DOMINUS, /asks for a ticket, save it with create_ticket_draft instead of making it in the tracker/)
})
