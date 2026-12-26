import { NOW, ok } from '../world.mjs'
import { eventOf, groupsOf, putEvent, ruleFor, ruleOf, rulesOf } from '../../../backend/settings/automations.ts'
const ENVS = [{ id: 'a1b2c3d4e5f6', name: 'Staging' }, { id: 'b2c3d4e5f6a1', name: 'Local with test data' }]
export const rule = (app, event, which, act, o = {}) => {
  const { board, ...rest } = o
  return ruleFor(eventOf(app, event), { id: `${app}-${event}-${which}-${act}`, which, act, ...rest, ...(event === 'column' ? { board: board ?? '42' } : {}) })
}
const forge = app => [
  rule(app, 'opened', 'me', 'monitor', { opt: '7' }), rule(app, 'opened', '@amy', 'monitor', { opt: '1' }),
  rule(app, 'asked', 'me', 'review'), rule(app, 'asked', 'me', 'test', { env: 'a1b2c3d4e5f6' }),
  rule(app, 'comment', '@amy', 'fix', { gate: 'agent' }), rule(app, 'comment', '@sam', 'askFirst', { gate: 'ask' }), rule(app, 'comment', app === 'github' ? '@renovate[bot]' : '@deploy-bot', 'ignore'), rule(app, 'comment', 'rest', 'fix', { gate: 'ask' }),
  rule(app, 'answer', '@amy', 'reply', { gate: 'ask' }), rule(app, 'answer', 'rest', 'reply', { gate: 'agent' }),
  rule(app, 'behind', 'clean', 'rebase', { gate: 'auto' }), rule(app, 'behind', 'conflict', 'rebase', { gate: 'ask' }),
  rule(app, 'pushed', 'local', 'move', { gate: 'agent' }), rule(app, 'run', 'me', 'watch'),
  rule(app, 'after', 'monitored', 'follow', { opt: 'passes', gate: 'auto' }), rule(app, 'fails', 'monitored', 'fix', { gate: 'ask' }),
  rule(app, 'flaky', 'pr', 'retry', { isOn: false }), rule(app, 'flaky', 'pipeline', 'retry', { gate: 'auto' }),
  ...(app === 'gitlab' ? [rule(app, 'manual', 'pr', 'run', { gate: 'ask' })] : []),
  rule(app, 'deploy', 'rest', 'approve'),
  rule(app, 'open', app === 'github' ? 'github.com/acme/docs' : 'gitlab.acme.dev/platform/billing', 'open', { gate: 'auto' }), rule(app, 'open', 'rest', 'open', { gate: 'ask' }), rule(app, 'byhand', 'rest', 'push', { gate: 'ask' }),
  rule(app, 'merged', 'session', 'close'), rule(app, 'merged', 'monitor', 'clean'), rule(app, 'closed', 'session', 'close', { isOn: false }),
]
export const rules = () => rulesOf([
  rule('jira', 'column', '1', 'work'), rule('jira', 'column', '2', 'review', { opt: 'fix' }), rule('jira', 'column', '3', 'test', { env: 'a1b2c3d4e5f6' }),
  rule('jira', 'comment', 'rest', 'post', { gate: 'ask' }), rule('jira', 'filed', 'draft', 'close'),
  ...forge('github'), ...forge('gitlab'),
  rule('sessions', 'ends', 'saved', 'remove'), rule('sessions', 'ends', 'unsaved', 'remove', { gate: 'ask' }),
])
export const BOARD = { id: '42', name: 'Payments', columns: ['To Do', 'In Progress', 'In Review', 'In Testing', 'Done'].map((name, i) => ({ id: String(i), name })) }
const NAMES = { jira: 'Jira', github: 'GitHub', gitlab: 'GitLab', sessions: 'Sessions' }
const person = name => ({ name, isBot: name.endsWith('[bot]') })
export const state = () => ({
  rules: rules(), board: BOARD, savedAt: NOW,
  where: { jira: ['Payments'], github: ['github.com'], gitlab: ['gitlab.acme.dev'], sessions: [] },
  people: { github: ['amy', 'sam', 'kim', 'noor', 'renovate[bot]', 'kestrel'].map(person), gitlab: ['amy', 'sam', 'kim'].map(person) },
  repos: { github: ['api', 'api-client', 'docs', 'infra', 'web'].map(x => `github.com/acme/${x}`), gitlab: ['billing', 'ledger'].map(x => `gitlab.acme.dev/platform/${x}`) },
})
export const view = a => {
  const gone = [...new Set(a.rules.flatMap(r => (r.env && !ENVS.some(e => e.id === r.env) ? [r.env] : [])))]
  const envs = [...ENVS, ...gone.map(id => ({ id, name: 'A deleted environment' }))]
  return { apps: Object.keys(NAMES).map(id => ({ id, name: NAMES[id], where: a.where[id], groups: groupsOf(id, envs) })), rules: a.rules, savedAt: a.savedAt, board: a.board, people: a.people, repos: a.repos }
}
export const listen = w => {
  w.auto = state()
  w.replies['GET /v1/automations'] = () => ok(view(w.auto))
  w.replies['PUT /v1/automations/*/*'] = ({ path, body }) => {
    const [, , , app, event] = path.split('/')
    const mine = body.rules.map(ruleOf)
    if (mine.some(r => !r)) throw new Error(`a rule the backend would refuse: ${JSON.stringify(body.rules)}`)
    w.auto = { ...w.auto, savedAt: w.auto.savedAt + 1, rules: putEvent(w.auto.rules, eventOf(app, event), mine, event === 'column' ? w.auto.board.id : undefined) }
    return ok(view(w.auto))
  }
}
export const change = (w, app, event, mine) => {
  w.auto.rules = rulesOf([...w.auto.rules.filter(r => r.app !== app || r.event !== event), ...mine])
}
