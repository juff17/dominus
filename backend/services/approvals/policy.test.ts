import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Rule } from '../../settings/automations.ts'
import { aRule, rulesWith } from '../../settings/rule-fixtures.test.ts'
import { decide } from './policy.ts'

const gh = { forge: 'github', host: 'github.com', project: 'acme/web' }
const gl = { forge: 'gitlab', host: 'gitlab.com', project: 'acme/api' }
type Sent = Record<string, unknown> & { kind: string }
const sent = (p: Sent): Sent => {
  const pr = (p.pr ?? gh) as typeof gh
  return { pr, pushes_to: `${pr.host}/${pr.project}`, ...p }
}
const policy = (p: Sent, rules: readonly Rule[] = rulesWith()): string => decide(sent(p), rules).policy
const by = (author: string) => ({ kind: 'reply', thread: { author } })

test('the starting rules ask for everything, except a flaky job in a watched pipeline', () => {
  for (const kind of ['push', 'open', 'retry', 'move', 'worktree', 'deploy', 'comment', 'general', 'delete', 'resolve', 'jira', 'notice']) assert.equal(policy({ kind }), 'ask', kind)
  assert.equal(policy(by('alice')), 'ask')
  assert.equal(policy({ kind: 'manual', pr: gl }), 'ask')
  assert.equal(policy({ kind: 'retry', pr: { ...gh, isPipeline: true } }), 'auto')
})

test('a deployment, a PR comment and a notice ask whatever the rules say', () => {
  const loose = rulesWith(Object.fromEntries(rulesWith().filter(r => r.gate && r.event !== 'deploy').map(r => [r.id, { gate: 'auto' as const }])))
  for (const kind of ['deploy', 'comment', 'general', 'delete', 'resolve', 'notice', 'something-new']) assert.equal(policy({ kind }, loose), 'ask', kind)
  assert.equal(policy({ kind: 'manual', pr: { ...gl, isPipeline: true } }, loose), 'ask')
  assert.deepEqual(decide({ kind: 'deploy', pr: gh }, loose).rules, [])
})

test('GitHub and GitLab have their own rules', () => {
  const rules = rulesWith({ 'gitlab-flaky-pr-retry': { gate: 'auto' } })
  assert.deepEqual([policy({ kind: 'retry', pr: gl }, rules), policy({ kind: 'retry', pr: gh }, rules)], ['auto', 'ask'])
})

test('a reply follows the first rule that names its author, a bot with or without its ending', () => {
  const rules = rulesWith({}, [aRule('github', 'answer', '@renovate[bot]', 'reply', { gate: 'auto' }), aRule('github', 'answer', '@Bob', 'leave')])
  assert.equal(policy(by('renovate[bot]'), rules), 'auto')
  assert.equal(policy(by('renovate'), rules), 'auto')
  assert.equal(policy(by('bob'), rules), 'off')
  assert.equal(policy(by('alice'), rules), 'ask')
  assert.equal(policy({ kind: 'reply' }, rules), 'ask')
})

test('a reply to someone whose comments only get a reply follows that rule, and one to someone ignored is off', () => {
  const rules = rulesWith({ 'github-answer-rest-reply': { gate: 'auto' } }, [aRule('github', 'comment', '@carl', 'reply', { gate: 'agent' }), aRule('github', 'comment', '@dependabot[bot]', 'ignore')])
  assert.equal(policy(by('carl'), rules), 'agent')
  assert.equal(policy(by('dependabot[bot]'), rules), 'off')
  assert.deepEqual(decide({ pr: gh, ...by('dependabot[bot]') }, rules).off?.event, 'comment')
  assert.equal(policy(by('alice'), rules), 'auto')
})

test('a rule switched off turns its kind off, for that app alone', () => {
  const rules = rulesWith({ 'github-flaky-pr-retry': { isOn: false }, 'github-pushed-local-move': { isOn: false }, 'gitlab-manual-pr-run': { isOn: false } })
  assert.deepEqual([policy({ kind: 'retry' }, rules), policy({ kind: 'move' }, rules), policy({ kind: 'manual', pr: gl }, rules)], ['off', 'off', 'off'])
  assert.deepEqual([policy({ kind: 'retry', pr: gl }, rules), policy({ kind: 'move', pr: gl }, rules)], ['ask', 'ask'])
  assert.equal(policy({ kind: 'retry', pr: { ...gh, isPipeline: true } }, rules), 'auto')
})

test('watching on after a merge follows its own rule: off at first, then ask or automatic', () => {
  assert.equal(policy({ kind: 'follow' }), 'off')
  for (const gate of ['ask', 'auto'] as const) assert.equal(policy({ kind: 'follow' }, rulesWith({ 'github-after-monitored-follow': { isOn: true, gate } })), gate)
  assert.equal(policy({ kind: 'follow', pr: gl }, rulesWith({ 'github-after-monitored-follow': { isOn: true } })), 'off')
})

const rebase = (kind: string, fresh = 0, more = {}) => ({ kind: 'push', rebase: kind, fresh, isWatched: true, ...more })

test('a rebase alone follows its own rule, and asks when that rule is off', () => {
  const rules = rulesWith({ 'github-behind-clean-rebase': { gate: 'auto' }, 'github-behind-conflict-rebase': { gate: 'agent' } })
  assert.deepEqual([policy(rebase('clean'), rules), policy(rebase('conflict'), rules)], ['auto', 'agent'])
  const off = rulesWith({ 'github-behind-clean-rebase': { gate: 'auto', isOn: false } })
  assert.equal(policy(rebase('clean'), off), 'ask')
  assert.equal(decide(sent(rebase('clean')), off).isFixed, true)
})

test('a rebase with new commits needs both rules to allow it', () => {
  const clean = { 'github-behind-clean-rebase': { gate: 'auto' as const } }
  assert.equal(policy(rebase('clean', 1, { reason: 'review' }), rulesWith(clean)), 'ask')
  assert.equal(policy(rebase('clean', 1, { reason: 'review' }), rulesWith({ ...clean, 'github-comment-rest-fix': { gate: 'agent' } })), 'agent')
  assert.equal(policy(rebase('clean', 1, { reason: 'review' }), rulesWith({ ...clean, 'github-comment-rest-fix': { gate: 'auto' } })), 'auto')
})

const review = (authors: string[], more = {}) => ({ kind: 'push', reason: 'review', authors, isWatched: true, ...more })

test('a push for review comments follows the rules of who wrote them, the strictest when they differ', () => {
  const rules = rulesWith({}, [aRule('github', 'comment', '@renovate[bot]', 'fix', { gate: 'auto' }), aRule('github', 'comment', '@alice', 'askFirst', { gate: 'agent' })])
  assert.equal(policy(review(['renovate[bot]']), rules), 'auto')
  assert.equal(policy(review(['renovate[bot]', 'alice']), rules), 'agent')
  assert.equal(policy(review(['renovate[bot]', 'zoe']), rules), 'ask')
})

test('a push that names no comments counts the strictest rule, so leaving them out gains nothing', () => {
  const rules = rulesWith({}, [aRule('github', 'comment', '@renovate[bot]', 'fix', { gate: 'auto' })])
  assert.equal(policy(review([]), rules), 'ask')
})

test('a push that names no comments asks when someone’s comments are only replied to or ignored', () => {
  const auto = { 'github-comment-rest-fix': { gate: 'auto' as const } }
  assert.equal(policy(review([]), rulesWith(auto)), 'auto')
  for (const act of ['reply', 'ignore']) assert.equal(policy(review([]), rulesWith(auto, [aRule('github', 'comment', '@carl', act)])), 'ask', act)
})

test('a push or a new PR that goes to another repo than the one it names asks, whatever the rules say', () => {
  const loose = rulesWith(Object.fromEntries(rulesWith().filter(r => r.gate && r.event !== 'deploy').map(r => [r.id, { gate: 'auto' as const }])))
  for (const kind of ['push', 'open']) {
    assert.equal(policy({ kind }, loose), 'auto', kind)
    for (const pushes_to of ['github.com/acme/docs', 'ghe.corp/acme/web', '', undefined]) assert.equal(policy({ kind, pushes_to }, loose), 'ask', `${kind} ${pushes_to}`)
  }
  assert.equal(policy({ kind: 'push', rebase: 'clean', fresh: 0, pushes_to: 'github.com/acme/docs' }, loose), 'ask')
})

test('a host’s port makes no difference to a repo’s rule', () => {
  const rules = rulesWith({ 'gitlab-byhand-rest-push': { gate: 'auto' } }, [aRule('gitlab', 'byhand', 'git.corp:8443/team/api', 'push')])
  const pr = { forge: 'gitlab', host: 'git.corp:8443', project: 'team/api' }
  assert.equal(policy({ kind: 'push', pr, pushes_to: 'git.corp/team/api' }, rules), 'ask')
  assert.equal(policy({ kind: 'push', pr: { ...pr, host: 'git.corp' }, pushes_to: 'git.corp/team/api' }, rules), 'ask')
  assert.equal(policy({ kind: 'push', pr: { ...pr, project: 'team/web' }, pushes_to: 'git.corp/team/web' }, rules), 'auto')
})

test('a push for a comment its rule leaves unfixed asks, and has no Always', () => {
  const rules = rulesWith({ 'github-comment-rest-fix': { gate: 'auto' } }, [aRule('github', 'comment', '@carl', 'reply', { gate: 'auto' }), aRule('github', 'comment', '@bot', 'ignore')])
  for (const a of ['carl', 'bot']) assert.deepEqual([policy(review([a]), rules), decide(sent(review([a])), rules).isFixed], ['ask', true], a)
})

test('a push that fixes CI follows the failing run rule', () => {
  const rules = rulesWith({ 'github-fails-monitored-fix': { gate: 'auto' } })
  assert.equal(policy({ kind: 'push', reason: 'ci', isWatched: true }, rules), 'auto')
  assert.equal(policy({ kind: 'push', isWatched: true }, rules), 'ask')
})

test('a session that watches no PR can’t borrow a looser rule by naming a reason', () => {
  const rules = rulesWith({ 'github-fails-monitored-fix': { gate: 'auto' }, 'github-comment-rest-fix': { gate: 'auto' } })
  for (const reason of ['ci', 'review']) assert.equal(policy({ kind: 'push', reason, isWatched: false }, rules), 'ask', reason)
  const open = rulesWith({ 'github-fails-monitored-fix': { gate: 'auto' }, 'github-byhand-rest-push': { gate: 'auto' } })
  assert.equal(policy({ kind: 'push', reason: 'ci', isWatched: false }, open), 'auto')
})

test('pushing and opening can differ for one repo', () => {
  const rules = rulesWith({}, [aRule('github', 'byhand', 'github.com/acme/web', 'push', { gate: 'auto' }), aRule('github', 'open', 'github.com/Acme/Docs', 'open', { gate: 'agent' })])
  const other = { ...gh, project: 'acme/docs' }
  assert.deepEqual([policy({ kind: 'push' }, rules), policy({ kind: 'push', pr: other }, rules)], ['auto', 'ask'])
  assert.deepEqual([policy({ kind: 'open' }, rules), policy({ kind: 'open', pr: other }, rules)], ['ask', 'agent'])
})

test('a Jira comment follows its own rule, whoever proposes it', () => {
  const pr = { forge: 'jira', repo: 'ENG-412' }
  for (const gate of ['ask', 'agent', 'auto'] as const) assert.equal(policy({ kind: 'jira', pr }, rulesWith({ 'jira-comment-rest-post': { gate } })), gate)
  assert.equal(policy({ kind: 'jira', pr }, rulesWith().filter(r => r.id !== 'jira-comment-rest-post')), 'ask')
})

test('deleting a worktree with unsaved work follows its own tab’s rule, and asks while that is off or the tab isn’t known', () => {
  const auto = rulesWith({ 'github-ends-unsaved-remove': { isOn: true, gate: 'auto' }, 'gitlab-ends-unsaved-remove': { isOn: false, gate: 'auto' } })
  assert.deepEqual(['github', 'gitlab', undefined, 'sessions'].map(app => policy({ kind: 'worktree', tree: { app } }, auto)), ['auto', 'ask', 'ask', 'ask'])
})
