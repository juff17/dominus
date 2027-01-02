import { spawn, spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { CONF, REPO, sandbox } from '../harness.mjs'
import { GITLAB_HOST, PROJECT, pullUrl, REPO_NAME } from '../fixtures/names.ts'
import { contract, dir, file } from '../../backend/core/contract.ts'
import { endServers } from '../leftovers.mjs'
import { changeJobs, saveJobs } from './jobs.mjs'

const FORGE = join(REPO, 'tests/fixtures/forge/fake-forge.mjs')
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000' + '1f15c4890000000d49444154789c63f8cfc0f01f0005000201a5d2a1b20000000049454e44ae426082', 'hex')

const LAST_WORDS_MS = 5000

const slug = p => p.replace(/[^a-zA-Z0-9]/g, '-')
const iso = ms => new Date(ms).toISOString()

const COMMANDS = [
  { name: 'dominus:check', description: '(dominus) Review and test one change in a single run', argumentHint: '[ticket | PR | branch]' },
  { name: 'dominus:review', description: '(dominus) Review a change without testing it', argumentHint: '[ticket | PR | branch]' },
  { name: 'dominus:test', description: '(dominus) Test a change in the running app', argumentHint: '[ticket | PR | branch]' },
  { name: 'review', description: 'Review a pull request', argumentHint: '[PR]', builtin: true },
  { name: 'code-review', description: 'Review the current diff for bugs', argumentHint: '[low | medium | high]', builtin: true },
  { name: 'compact', description: 'Free up context by summarizing the conversation so far', argumentHint: '', builtin: true },
  { name: 'usage', description: 'Show session cost and plan usage', argumentHint: '', aliases: ['cost', 'stats'], builtin: true },
  { name: 'model', description: 'Set the AI model', argumentHint: '<model>', builtin: true },
  { name: 'agents', description: '(removed) Ask Claude to manage subagents', argumentHint: '', builtin: true },
]

const CLAUDE = `
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chatScreen } from ${JSON.stringify(join(import.meta.dirname, 'chat-screen.mjs'))}
import { changeJobs } from ${JSON.stringify(join(import.meta.dirname, 'jobs.mjs'))}
const W = process.env.E2E_WORLD
const args = process.argv.slice(2)
appendFileSync(join(W, 'claude-calls'), JSON.stringify({ args, cwd: process.cwd() }) + '\\n')
const claude = process.env.CLAUDE_CONFIG_DIR
const slug = p => p.replace(/[^a-zA-Z0-9]/g, '-')
function session(id, job, cwd, name, prompt, pid = Number(process.env.E2E_AGENT_PID)) {
  mkdirSync(join(claude, 'sessions'), { recursive: true })
  const named = name ? { name, nameSource: 'peer' } : { name: prompt }
  writeFileSync(join(claude, 'sessions', id + '.json'), JSON.stringify({ sessionId: id, pid, cwd, ...(job ? { kind: 'bg', jobId: job } : { kind: 'interactive' }), status: 'busy', startedAt: Date.now(), statusUpdatedAt: Date.now(), ...named }))
  const dir = join(claude, 'projects', slug(cwd))
  mkdirSync(dir, { recursive: true })
  const entries = [...(name ? [{ type: 'agent-name', agentName: name }] : []), ...(!prompt ? [] : [{ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: prompt } }])]
  writeFileSync(join(dir, id + '.jsonl'), entries.map(e => JSON.stringify(e) + '\\n').join(''))
}
const trusted = root => {
  try {
    return JSON.parse(readFileSync(join(claude, '.claude.json'), 'utf8')).projects?.[root]?.hasTrustDialogAccepted === true
  } catch {
    return false
  }
}
const needsTrust = () => {
  try {
    return JSON.parse(readFileSync(join(W, 'needs-trust.json'), 'utf8')).some(root => (process.cwd() + '/').startsWith(root + '/') && !trusted(root))
  } catch {
    return false
  }
}
if (args[0] === '--bg' && needsTrust()) {
  process.stderr.write('Workspace not trusted. Run \\x60claude\\x60 in ' + process.cwd() + ' once and accept the trust prompt, then retry.\\n')
  process.exit(1)
}
if (args[0] === 'agents') {
  process.stdout.write(readFileSync(join(W, 'jobs.json'), 'utf8'))
} else if (args[0] === 'respawn') {
  const j = changeJobs(W, list => {
    const found = list.find(x => x.id === args[1])
    if (found) Object.assign(found, { pid: Number(process.env.E2E_AGENT_PID), state: 'working' })
    return found
  })
  if (!j) { process.stderr.write('no such job\\n'); process.exit(1) }
  if (existsSync(join(W, 'respawns-at-rest'))) {
    const at = join(claude, 'sessions', j.sessionId + '.json')
    writeFileSync(at, JSON.stringify({ ...JSON.parse(readFileSync(at, 'utf8')), pid: j.pid, status: 'idle', startedAt: Date.now(), statusUpdatedAt: Date.now() }))
  } else session(j.sessionId, j.id, j.cwd, j.name, 'again')
  process.stdout.write('Respawned ' + j.id + '\\n')
} else if (args.includes('stream-json')) {
  if (existsSync(join(W, 'no-commands'))) process.exit(1)
  process.stdin.once('data', () => process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', response: { commands: ${JSON.stringify(COMMANDS)} } } }) + '\\n'))
  setInterval(() => {}, 1000)
} else if (args[0] === 'attach' && existsSync(join(W, 'chat-' + args[1] + '.json'))) {
  chatScreen(join(W, 'chat-' + args[1] + '.json'))
} else if (args[0] === 'attach') {
  process.stdout.write('attached to ' + args[1] + '\\r\\n> ')
  process.stdin.on('data', d => {
    appendFileSync(join(W, 'typed'), JSON.stringify({ job: args[1], text: String(d) }) + '\\n')
    process.stdout.write(d)
  })
  setInterval(() => {}, 1000)
} else if (args[0] === '--bg' && args[1] === '--resume') {
  const j = changeJobs(W, list => Object.assign(list.find(x => x.sessionId === args[2]), { pid: Number(process.env.E2E_AGENT_PID), state: 'working', cwd: process.cwd() }))
  session(j.sessionId, j.id, j.cwd, j.name, 'carry on')
  process.stdout.write('backgrounded · ' + j.id + '\\n  claude attach ' + j.id + '    open in this terminal\\n')
} else if (args[0] === '--bg') {
  const name = args.includes('--name') ? args[args.indexOf('--name') + 1] : ''
  const prompt = args.at(-2) === '--settings' ? '' : args.at(-1)
  const job = changeJobs(W, list => {
    const n = list.length + 1
    const id = 'started-' + n
    const job = 'job-started-' + n
    session(id, job, process.cwd(), name, prompt)
    list.push({ kind: 'background', id: job, sessionId: id, name: name || prompt, cwd: process.cwd(), startedAt: Date.now(), pid: Number(process.env.E2E_AGENT_PID) })
    return job
  })
  process.stdout.write('backgrounded · ' + job + '\\n  claude attach ' + job + '    open in this terminal\\n')
} else if (args[0] === '--session-id' || args[0] === '--resume') {
  const id = args[1]
  const name = args.includes('--name') ? args[args.indexOf('--name') + 1] : ''
  const prompt = args[0] === '--resume' ? 'carry on' : args.at(-2) === '--settings' || args.at(-2) === '--append-system-prompt-file' ? '' : args.at(-1)
  const asks = /^Ask to run (.+)$/.exec(prompt)?.[1]
  session(id, '', process.cwd(), name, prompt, process.pid)
  process.stdout.write('hosting ' + id + '\\r\\n> ')
  if (asks) {
    const file = JSON.parse(readFileSync(join(claude, 'sessions', id + '.json'), 'utf8'))
    appendFileSync(join(claude, 'projects', slug(process.cwd()), id + '.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'ask-1', name: 'Bash', input: { command: asks } }] } }) + '\\n')
    process.stdin.setRawMode(true)
    process.stdin.on('data', d => appendFileSync(join(W, 'keys'), JSON.stringify([id, String(d)]) + '\\n'))
    process.stdout.write('\\r\\n' + '─'.repeat(40) + '\\r\\n Bash command\\r\\n\\r\\n   ' + asks + '\\r\\n\\r\\n Do you want to proceed?\\r\\n ❯ 1. Yes\\r\\n   2. No\\r\\n')
    unlinkSync(join(claude, 'sessions', id + '.json'))
    writeFileSync(join(claude, 'sessions', process.pid + '.json'), JSON.stringify({ ...file, status: 'waiting' }))
  }
  setInterval(() => {}, 1000)
} else process.stdout.write('ok\\n')
`

function killGroup(pid) {
  try {
    process.kill(-pid, 'SIGTERM')
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) throw err
  }
}

const exited = child => /** @type {Promise<void>} */ (new Promise(r => (child.exitCode !== null || child.signalCode !== null ? r() : child.once('exit', () => r()))))

const RUNTIME = Object.values(contract.files).flatMap(f => (f.dir === 'run' ? [f.path] : []))

const BESIDE = /^\.(?:start|moving|[0-9a-f]+\.tmp|(?:start\.)?stale\.\d+\.\d+)$/

/** @param {string} run the runtime folder */
export const unlisted = run => readdirSync(run).filter(name => !RUNTIME.some(path => name === path || (name.startsWith(path) && BESIDE.test(name.slice(path.length)))))

function program(dir, name, text) {
  const path = join(dir, name)
  writeFileSync(path, text)
  chmodSync(path, 0o755)
  return path
}

const adf = (...content) => ({ type: 'doc', version: 1, content })
const para = text => ({ type: 'paragraph', content: [{ type: 'text', text }] })

const FIELDS = [
  ['customfield_10016', 'Story points', { type: 'number', custom: 'com.pyxis.greenhopper.jira:jsw-story-points' }, 3],
  ['customfield_10019', 'Rank', { type: 'any', custom: 'com.pyxis.greenhopper.jira:gh-lexo-rank' }, '0|i0015f:'],
  ['customfield_10060', 'Software engineer', { type: 'user', custom: 'acme:userpicker' }, { accountId: 'a1', displayName: 'Robin Vale' }],
  ['customfield_10061', 'Reviewers', { type: 'array', items: 'user', custom: 'acme:multiuserpicker' }, [{ displayName: 'Sam Lee' }, { displayName: 'Kit Moss' }]],
  ['customfield_10062', 'Product area', { type: 'option-with-child', custom: 'acme:cascadingselect' }, { value: 'Partners', child: { value: 'Exports' } }],
  ['customfield_10063', 'Design', { type: 'string', custom: 'acme:url' }, 'https://design.example.com/exports'],
  ['customfield_10064', 'Rollout notes', { type: 'string', custom: 'acme:textarea' }, adf(para('Turn it on for one partner first.'))],
  ['customfield_10065', 'QA owner', { type: 'user', custom: 'acme:userpicker' }, null],
  ['duedate', 'Due date', { type: 'date', system: 'duedate' }, '2027-01-15'],
]

const JIRA = {
  '/issue/ENG-1/comment': { total: 1, comments: [{ id: '1', author: { displayName: 'Sam Lee' }, created: '2026-11-21T09:00:00.000+0000', body: adf(para('Partners share one key, so limit per tenant.')) }] },
  '/issue/ENG-1?': {
    key: 'ENG-1',
    names: Object.fromEntries(FIELDS.map(([id, name]) => [id, name])),
    schema: Object.fromEntries(FIELDS.map(([id, , schema]) => [id, schema])),
    fields: {
      description: adf(
        para('As a partner, I want export calls limited, so that one tenant can’t slow the rest.'),
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Acceptance Criteria' }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { state: 'TODO' }, content: [{ type: 'text', text: 'The 101st call in a minute returns 429' }] }, { type: 'taskItem', attrs: { state: 'DONE' }, content: [{ type: 'text', text: 'Other tenants are not affected' }] }] },
      ),
      components: [],
      labels: ['exports'],
      reporter: { displayName: 'Sam Lee' },
      ...Object.fromEntries(FIELDS.map(([id, , , value]) => [id, value])),
      issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'ENG-4', fields: { summary: 'Fix the flaky checkout test', status: { name: 'To Do', statusCategory: { key: 'new' } }, issuetype: { name: 'Bug', iconUrl: '/images/icons/issuetypes/bug.svg' } } } }],
    },
  },
  '/rest/api/3/myself': { accountId: 'me-1', displayName: 'Me' },
  '/configuration': {
    name: 'Payments',
    columnConfig: {
      columns: [
        { name: 'To Do', statuses: [{ id: '1' }] },
        { name: 'In Progress', statuses: [{ id: '3' }] },
        { name: 'In Review', statuses: [{ id: '4' }] },
        { name: 'Done', statuses: [{ id: '5' }] },
      ],
    },
    estimation: { field: { fieldId: 'customfield_10016' } },
  },
  '/rest/api/3/status': [
    { id: '1', statusCategory: { key: 'new' } },
    { id: '3', statusCategory: { key: 'indeterminate' } },
    { id: '4', statusCategory: { key: 'indeterminate' } },
    { id: '5', statusCategory: { key: 'done' } },
  ],
  '/sprint?state=': { values: [{ id: 8, name: 'Sprint 42', state: 'active', startDate: '2026-11-18T00:00:00Z', endDate: '2026-12-16T00:00:00Z' }] },
  '/sprint/8/issue': {
    issues: [
      ['ENG-1', '1', null, 'Add rate limits to the export API', 'Partner API', 'Story'],
      ['ENG-2', '3', 'me-1', 'Retry failed webhook deliveries', 'Webhooks that never lose an event, however long the partner is down', 'Story'],
      ['ENG-3', '4', 'me-1', 'Show refunds on the invoice page', '', 'Task'],
      ['ENG-4', '1', null, 'Fix the flaky checkout test', '', 'Bug'],
    ].map(([key, status, who, summary, parent, type]) => ({
      key,
      fields: {
        summary,
        status: { id: status },
        issuetype: { name: type, iconUrl: `/images/icons/issuetypes/${type?.toLowerCase()}.svg` },
        priority: { name: 'High', iconUrl: '/images/icons/priorities/high.svg' },
        updated: '2026-11-22T10:00:00Z',
        assignee: who ? { accountId: who, displayName: 'Me' } : null,
        customfield_10016: 3,
        ...(parent && { parent: { key: 'ENG-90', fields: { summary: parent } } }),
      },
    })),
    isLast: true,
    nextPageToken: null,
  },
  '/transitions': {
    transitions: [
      { id: '21', name: 'Start', to: { id: '3', name: 'In Progress' }, isAvailable: true, fields: {} },
      { id: '41', name: 'Review', to: { id: '4', name: 'In Review' }, isAvailable: true, fields: {} },
    ],
  },
  '/rest/agile/1.0/board?': { values: [{ id: 42, name: 'Payments', location: { projectKey: 'ENG' } }], isLast: true },
  '/createmeta/ENG/issuetypes/10001': { fields: [{ fieldId: 'priority', name: 'Priority', required: false, schema: { type: 'priority' }, allowedValues: [{ id: '3', name: 'Medium' }] }, { fieldId: 'customfield_10001', name: 'Team', required: false, schema: { type: 'team' } }, { fieldId: 'customfield_10050', name: 'Sprint Team', required: true, schema: { type: 'option' }, allowedValues: [{ id: '7', value: 'Billing' }] }] },
  '/rest/api/3/search/jql': { issues: [{ key: 'ENG-1', fields: { customfield_10001: { id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Payments' } } }], isLast: true },
  '/createmeta/ENG/issuetypes?': { issueTypes: [{ id: '10001', name: 'Story' }] },
  '/rest/api/2/issue': { key: 'ENG-50' },
  '/rest/agile/1.0/board/42': { id: 42, name: 'Payments', location: { projectKey: 'ENG' } },
}

const NEW_ISSUE = 'ENG-5'

const ICON_FOLDER = '/images/icons/'
const icon = path => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="none" stroke-width="1.5">${path}</svg>`
const ICONS = {
  'issuetypes/story.svg': icon('<path stroke="#6a9a23" d="M3.7 2.500h8.500v11L8 10.500l-4.300 3z"/>'),
  'issuetypes/bug.svg': icon('<path stroke="#f15b50" d="M5 5h6v5a3 3 0 0 1-6 0zM1.500 8H5M11 8h3.500M6 5a2 2 0 0 1 4 0"/>'),
  'priorities/high.svg': icon('<path stroke="#f15b50" d="m2.500 10 5.500-4 5.500 4"/>'),
}

function jiraServer(callsFile, said) {
  const jira = structuredClone(JIRA)
  const move = (key, id) => {
    const to = jira['/transitions'].transitions.find(x => x.id === id)?.to
    const issue = jira['/sprint/8/issue'].issues.find(x => x.key === key)
    if (!to || !issue) return null
    issue.fields.status = { id: to.id }
    return {}
  }
  const answer = (method, url, body) => {
    if (method === 'POST' && url.endsWith('/rest/api/2/issue')) return { id: '5', key: NEW_ISSUE }
    const moved = method === 'POST' && /\/issue\/([^/]+)\/transitions$/.exec(url)?.[1]
    if (moved) return move(moved, body.transition.id)
    const asked = /\/issue\/([^/?]+)\?fields=assignee,status$/.exec(url)?.[1]
    if (asked) return jira['/sprint/8/issue'].issues.find(x => x.key === asked) ?? null
    const key = Object.keys(jira).find(k => url.includes(k))
    return key && !url.includes('/rest/software/') ? jira[key] : null
  }
  const server = createServer(async (req, res) => {
    const url = req.url ?? ''
    let sent
    if (req.method !== 'GET') {
      const parts = []
      for await (const part of req) parts.push(part)
      const text = Buffer.concat(parts).toString()
      const isJson = (req.headers['content-type'] ?? '').includes('json')
      sent = isJson ? JSON.parse(text) : text.length
      appendFileSync(callsFile, `${JSON.stringify({ method: req.method, url, body: sent })}\n`)
    }
    const drawn = url.startsWith(ICON_FOLDER) && ICONS[url.slice(ICON_FOLDER.length)]
    if (drawn) {
      res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(drawn)
      return
    }
    const other = [...said].find(([part, a]) => url.includes(part) && (!a.method || a.method === req.method))?.[1]
    const isTold = !!other && 'body' in other
    const found = structuredClone(isTold ? other.body : answer(req.method, url, sent))
    if (!isTold && !found) {
      res.writeHead(404).end()
      return
    }
    other?.asked?.()
    if (other?.lost === 'drop') req.socket.destroy()
    if (other?.lost) return
    await other?.after
    res.writeHead(other?.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(found))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function repo(dir, origin) {
  mkdirSync(dir, { recursive: true })
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'sync.js'), 'export function sync() {\n  return fetch(url)\n}\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  const lease = git('rev-parse', 'HEAD')
  spawnSync('git', ['init', '-q', '--bare', origin])
  git('remote', 'add', 'origin', origin)
  git('push', '-q', 'origin', `${lease}:refs/heads/jd/sync-retry`)
  writeFileSync(join(dir, 'sync.js'), 'export async function sync() {\n  try {\n    return await fetch(url)\n  } catch {\n    return fetch(url)\n  }\n}\n')
  git('commit', '-qam', 'Retry the sync once')
  const first = git('rev-parse', 'HEAD')
  writeFileSync(join(dir, 'log.js'), "export const log = msg => console.error('sync', msg)\n")
  git('add', '.')
  git('commit', '-qm', 'Log the retry')
  return { lease, first, head: git('rev-parse', 'HEAD') }
}

export async function world({ pushesTo = '' } = {}) {
  const box = sandbox('e2e')
  const root = box.root
  const bin = join(root, 'bin')
  mkdirSync(bin, { recursive: true })
  const now = Date.now()
  const node = process.execPath

  const startAgentProc = () => spawn('sleep', ['86400'], { stdio: 'ignore' })
  let agentProc = startAgentProc()
  const monitorCommand = `sleep 3601.${randomInt(1e9)}; true`
  const monAgentProc = spawn('sh', ['-c', `sh -c '${monitorCommand}' >/dev/null & echo $!; exec sleep 3602`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  const monitorPid = Number(String((await once(monAgentProc.stdout, 'data'))[0]))

  program(bin, 'claude', `#!/bin/sh\nexec "${node}" "${join(root, 'claude.mjs')}" "$@"\n`)
  writeFileSync(join(root, 'claude.mjs'), CLAUDE)
  program(bin, 'gh', `#!/bin/sh\nexec "${node}" "${FORGE}" gh "$@"\n`)
  program(bin, 'glab', `#!/bin/sh\nexec "${node}" "${FORGE}" glab "$@"\n`)
  const terminal = `#!/bin/sh\nexec "${node}" -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)) + "\\n")' "${join(root, 'terminal-calls')}" "$@"\n`
  program(bin, 'ghostty', terminal)
  program(bin, 'myterm', terminal)
  writeFileSync(join(root, 'jobs.json'), '[]')
  writeFileSync(join(root, 'claude-calls'), '')
  writeFileSync(join(root, 'forge-calls'), '')

  writeFileSync(join(root, 'jira-calls'), '')
  /** @type {Map<string, { method?: string, status?: number, body?: unknown, after?: Promise<unknown>, asked?: () => void, lost?: 'drop' | 'silence' }>} */
  const jiraSaid = new Map()
  const jira = await jiraServer(join(root, 'jira-calls'), jiraSaid)
  const envFile = join(root, 'dominus.env')
  writeFileSync(envFile, '')

  const env = {
    ...box.env,
    PATH: `${bin}:${box.env.PATH}`,
    E2E_WORLD: root,
    E2E_AGENT_PID: String(agentProc.pid),
    FAKE_FORGE_CALLS: join(root, 'forge-calls'),
    FAKE_FORGE_SAID: join(root, 'forge-said'),
    AGENT_HUB_CLAUDE: join(bin, 'claude'),
    DOMINUS_ENV_FILE: envFile,
    JIRA_SITE: `http://127.0.0.1:${jira.address().port}`,
    JIRA_EMAIL: 'me@example.com',
    JIRA_API_TOKEN: 'not-a-real-token',
    JIRA_TOKEN_KIND: 'classic',
    AGENT_HUB_LOG_LEVEL: 'debug',
    DOMINUS_LATEST_URL: 'http://127.0.0.1:9/latest.json',
  }
  for (const k of ['TMUX', 'TMUX_PANE', 'DISPLAY', 'WAYLAND_DISPLAY', 'GITHUB_TOKEN', 'GH_TOKEN', 'GITLAB_TOKEN']) delete env[k]

  box.settings({
    'monitors.githubHosts': ['github.com'],
    'monitors.gitlabHosts': [GITLAB_HOST],
    'monitors.githubPoll': 3600,
    'monitors.gitlabPoll': 3600,
    'jira.board': '42',
    'general.folder': join(root, 'projects'),
    'general.tray': false,
  })

  const projects = join(box.claude, 'projects')
  const cwd = name => {
    const d = join(root, 'projects', name)
    mkdirSync(d, { recursive: true })
    spawnSync('git', ['init', '-q', d])
    return d
  }
  const user = (at, content) => ({ type: 'user', timestamp: iso(at), message: { role: 'user', content } })
  const assistant = (at, content, extra = {}) => ({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', model: 'claude-opus-5-5', content, ...extra } })
  const tool = (id, name, input) => ({ type: 'tool_use', id, name, input })
  const result = (id, content = 'ok') => ({ type: 'tool_result', tool_use_id: id, content })
  const text = s => [{ type: 'text', text: s }]
  const min = m => now - m * 60_000
  const jobs = []
  const agent = (id, s, entries) => {
    const file = { sessionId: id, pid: agentProc.pid, kind: 'bg', status: 'idle', startedAt: min(90), statusUpdatedAt: min(30), ...(s.name ? { nameSource: 'peer' } : {}), ...s }
    box.write(join(box.claude, 'sessions', `${id}.json`), file)
    box.write(join(projects, slug(file.cwd), `${id}.jsonl`), `${entries.map(e => JSON.stringify(e)).join('\n')}\n`)
    if (file.jobId) jobs.push({ kind: 'background', id: file.jobId, sessionId: id, name: file.name, cwd: file.cwd, startedAt: file.startedAt, pid: file.pid })
  }
  const api = cwd('api')
  const web = cwd('web')
  agent('s-perm', { cwd: api, jobId: 'job-perm', name: 'flaky-test', status: 'waiting', statusUpdatedAt: min(2) }, [
    user(min(6), 'Fix the flaky checkout test'),
    assistant(min(2), [tool('b1', 'Bash', { command: 'npm test -- checkout' })], { usage: { input_tokens: 2, cache_creation_input_tokens: 473, cache_read_input_tokens: 164_000 } }),
  ])
  agent('s-work', { cwd: web, jobId: 'job-work', name: 'parser', status: 'busy', statusUpdatedAt: min(4) }, [
    { ...user(min(12), 'Refactor the parser'), gitBranch: 'worktree-refactor-the-parser-into-a-streaming-tokenizer' },
    assistant(min(4), [tool('r1', 'Read', { file_path: join(web, 'src/parse.js') })]),
  ])
  agent('s-done', { cwd: api, jobId: 'job-done', name: 'login-bug', statusUpdatedAt: min(15) }, [
    user(min(20), 'Fix the login bug'),
    assistant(min(16), [tool('e1', 'Edit', { file_path: join(api, 'login.js') })]),
    user(min(16), [result('e1')]),
    assistant(min(15), text('**Fixed** the login bug: the session cookie had the wrong path.'), { stop_reason: 'end_turn' }),
    { type: 'system', subtype: 'away_summary', content: 'I fixed the login bug by correcting the cookie path. Next is a review. (turn off recaps in /config)', timestamp: iso(min(14)) },
  ])
  agent('s-mon', { cwd: api, jobId: 'job-mon', name: 'babysit-77', statusUpdatedAt: min(20), pid: monAgentProc.pid }, [
    user(min(30), '/dominus:pr-babysit https://github.com/jd/gizmo/pull/77'),
    assistant(min(29), [tool('m1', 'Monitor', { command: monitorCommand, description: 'PR #77 pipeline' })]),
    user(min(29), [result('m1', 'Monitor started (task t1, expires in 8h)')]),
    assistant(min(28), text('Watching PR #77.'), { stop_reason: 'end_turn' }),
  ])
  jobs.push({ kind: 'background', id: 'job-stopped', sessionId: 's-stopped', name: 'nightly', cwd: web, startedAt: min(300) })
  box.write(join(projects, slug(web), 's-stopped.jsonl'), `${JSON.stringify(user(min(300), 'Run the nightly checks'))}\n`)
  jobs.push({ kind: 'background', id: 'job-past', sessionId: 's-past', name: 'login-retry', nameSource: 'peer', cwd: api, startedAt: min(500), state: 'done' })
  box.write(join(projects, slug(api), 's-past.jsonl'), `${[user(min(500), 'Retry the login on a 502\nTicket: AB-61 (jira)'), assistant(min(480), text('Done: it retries twice.'))].map(e => JSON.stringify(e)).join('\n')}\n`)
  jobs.push({ kind: 'background', id: 'job-watched', sessionId: 's-watched', name: 'babysit-76', nameSource: 'peer', cwd: api, startedAt: min(600), state: 'done' })
  box.write(join(projects, slug(api), 's-watched.jsonl'), `${JSON.stringify(user(min(600), '/dominus:pr-babysit https://github.com/jd/gizmo/pull/76'))}\n`)
  const lost = join(root, 'projects', 'web', '.claude', 'worktrees', 'AB-62-lost')
  jobs.push({ kind: 'background', id: 'job-lost', sessionId: 's-lost', name: 'lost-worktree', nameSource: 'peer', cwd: lost, startedAt: min(700), state: 'stopped' })
  box.write(join(projects, slug(lost), 's-lost.jsonl'), `${JSON.stringify(user(min(700), 'Tidy the web build'))}\n`)
  saveJobs(root, jobs)

  for (const name of ['dot-demo', 'gizmo-clone']) {
    const dir = join(box.home, 'projects', name)
    mkdirSync(dir, { recursive: true })
    spawnSync('git', ['init', '-q', dir])
    spawnSync('git', ['-C', dir, 'remote', 'add', 'origin', `https://github.com/jd/${name.replace('-clone', '')}.git`])
  }
  box.write(join(box.claude, 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'dominus@dominus': [{ scope: 'user' }] } })

  const panes = join(box.env.XDG_CACHE_HOME, 'claude-diagram-pane', 'panes')
  mkdirSync(panes, { recursive: true })
  writeFileSync(join(panes, '..', 'login.png'), PNG)
  writeFileSync(join(panes, 'job-job-done.json'), JSON.stringify({ diagrams: [{ title: 'Login flow', file: join(panes, '..', 'login.png'), width: 1, height: 1, kind: 'mermaid', source: 'flowchart LR\n  A-->B' }] }))

  const gizmo = join(root, 'projects', REPO_NAME)
  const origin = join(root, 'remotes', 'gizmo.git')
  const shas = repo(gizmo, origin)
  const trusted = { [join(root, 'projects')]: { hasTrustDialogAccepted: true }, [api]: { hasTrustDialogAccepted: true }, [web]: { hasTrustDialogAccepted: true }, [gizmo]: { hasTrustDialogAccepted: true } }
  for (const name of ['dot-demo', 'gizmo-clone']) {
    trusted[join(box.home, 'projects', name)] = { hasTrustDialogAccepted: true }
  }
  box.write(join(box.claude, '.claude.json'), { projects: trusted })
  const approvals = file('approvals', box.env)
  mkdirSync(approvals, { recursive: true })
  const proposal = p => writeFileSync(join(approvals, `${p.id}.json`), JSON.stringify({ status: 'pending', session: 's-mon', ...p }))
  proposal({
    id: '1001-push-gizmo',
    kind: 'push',
    at: min(9),
    title: 'Push 2 commits to jd/sync-retry',
    claude_session: 's-mon',
    pr: { url: pullUrl(77), host: 'github.com', project: PROJECT, forge: 'github', repo: REPO_NAME, ref: '#77' },
    ...(pushesTo ? { pushes_to: pushesTo } : {}),
    local: 'jd/sync-retry',
    remote: 'origin',
    branch: 'jd/sync-retry',
    worktree: gizmo,
    lease: shas.lease,
    head: shas.head,
    commits: [
      { sha: shas.head, subject: 'Log the retry', added: 1, removed: 0 },
      { sha: shas.first, subject: 'Retry the sync once', added: 5, removed: 1 },
    ],
    checks: [{ name: 'lint', ok: true }],
    removes: [],
  })
  proposal({
    id: '1002-reply-ci',
    kind: 'reply',
    at: min(6),
    title: 'ci-demo MR!128 · Reply: @amy on .gitlab-ci.yml:12',
    subject: 'ci-demo MR!128',
    action: 'Reply',
    detail: '@amy on .gitlab-ci.yml:12',
    claude_session: 's-mon',
    pr: { key: 'gitlab.example.com/jd/ci-demo#128', url: 'https://gitlab.example.com/jd/ci-demo/-/merge_requests/128', host: GITLAB_HOST, project: 'jd/ci-demo', number: 128, forge: 'gitlab', repo: 'ci-demo', ref: '!128', title: 'Cache the image per branch' },
    thread: { id: 'note:12', author: 'amy', where: '.gitlab-ci.yml:12', body: 'Cache it per branch?' },
    body: 'Done: the image is cached per branch.',
  })
  proposal({
    id: '1007-comment-ci',
    kind: 'comment',
    at: min(4),
    title: 'ci-demo MR!128 · Comment: .gitlab-ci.yml:12',
    subject: 'ci-demo MR!128',
    action: 'Comment',
    detail: '.gitlab-ci.yml:12',
    claude_session: 's-mon',
    key: 'comment:RIGHT:.gitlab-ci.yml:12:0123456789ab',
    pr: { key: 'gitlab.example.com/jd/ci-demo#128', url: 'https://gitlab.example.com/jd/ci-demo/-/merge_requests/128', host: GITLAB_HOST, project: 'jd/ci-demo', number: 128, forge: 'gitlab', repo: 'ci-demo', ref: '!128', title: 'Cache the image per branch' },
    comment: { path: '.gitlab-ci.yml', line: 12, side: 'RIGHT', sha: 'h1', refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' }, lines: [10, 12],
      around: [
        { old: 9, new: 11, kind: '', text: 'build:' },
        { old: 10, new: 12, kind: '', text: '  cache: {', at: true },
        { old: null, new: 13, kind: 'add', text: '    key: $CI_COMMIT_REF_SLUG' },
      ],
    },
    body: '[nit] Cache the image per branch.',
  })
  proposal({ id: '1003-retry', kind: 'retry', at: min(3), title: 'Retry test:unit on !128', claude_session: 's-mon', job: { name: 'test:unit', url: 'https://gitlab.example.com/g/r/-/jobs/9' } })
  proposal({ id: '1004-push-fail', kind: 'push', at: min(1), title: 'FAIL push to jd/broken', claude_session: 's-mon', worktree: gizmo, lease: shas.lease, head: shas.head, commits: [] })
  proposal({
    id: '1006-comment-gizmo',
    kind: 'comment',
    at: min(1),
    title: 'Comment on src/sync.js:4',
    claude_session: 's-mon',
    pr: { key: 'github.com/jd/gizmo#77', url: pullUrl(77), host: 'github.com', project: PROJECT, number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' },
    comment: { path: 'src/sync.js', line: 4, side: 'RIGHT', sha: 'abc1234' },
    body: 'This retries a 4xx too. Retry 5xx only.',
    context: 'The caller at lib/run.js:10-12 already retries. See https://example.com/retries.',
  })
  const shots = join(box.env.XDG_STATE_HOME, 'agent-hub', 'images', 'proposals', '1-e2e')
  const shot = (i, name) => {
    mkdirSync(join(shots, String(i)), { recursive: true })
    writeFileSync(join(shots, String(i), name), PNG)
    return join(shots, String(i), name)
  }
  proposal({
    id: '1005-jira-handed',
    images: [shot(0, '01-upload.png'), shot(1, '02-done.png')],
    kind: 'jira',
    status: 'handed',
    at: min(2),
    title: 'ENG-1 · Jira comment: 2 screenshots',
    subject: 'ENG-1',
    action: 'Jira comment',
    detail: '2 screenshots',
    claude_session: 's-mon',
    pr: { key: 'jira:ENG-1', url: 'https://example.atlassian.net/browse/ENG-1', number: 'ENG-1', forge: 'jira', repo: 'ENG-1', ref: '', title: 'Retry failed payouts' },
    body: 'Tested: it works.',
    result: { ok: true, message: 'Approved: the reviewer posts it to ENG-1', at: min(1), auto: false },
  })

  const notes = file('notes', box.env)
  mkdirSync(notes, { recursive: true })
  writeFileSync(join(notes, 'note-1.json'), JSON.stringify({ title: 'Pipeline passed', message: 'PR #77 is green', session: 's-mon', pane: '', at: min(1) }))

  box.write(box.env.TODO_FILE, {
    items: [
      { id: 'a1', title: 'Write the release notes', cat: 'docs', note: '', created: min(60), done: null, root: api, repo: 'api' },
      { id: 'b2', title: 'Look into the slow export', cat: 'bug', type: 'research', note: 'Only on big accounts', created: min(50), done: null, root: api, repo: 'api' },
      { id: 'c3', title: 'Rename the env vars', cat: 'follow-up', note: '', created: min(500), done: min(100), root: web, repo: 'web' },
    ],
  })

  const children = new Set()
  const close = async () => {
    const procs = [...children, agentProc, monAgentProc]
    for (const c of procs) c.kill('SIGTERM')
    killGroup(monAgentProc.pid)
    await Promise.all(procs.map(exited))
    jira.close()
    jira.closeAllConnections()
    box.cleanup()
  }

  const sock = join(box.env.XDG_RUNTIME_DIR, 'agent-hub', 'api.sock')
  let exports = 0
  async function exported() {
    const folder = join(root, 'exports', String(++exports))
    const r = await client(sock).call('POST', '/v1/data/export', { folder })
    if (r.status !== 200) throw new Error(`nothing exported: ${r.status} ${JSON.stringify(r.body)}`)
    return folder
  }
  const made = {
    box,
    root,
    bin,
    env,
    shas,
    origin,
    monPid: monAgentProc.pid,
    agentPid: agentProc.pid,
    monitorPid,
    jiraSaid,
    /** @param {string} name @param {unknown} answer */
    forgeSays: (name, answer) => box.write(join(root, 'forge-said', name), answer),
    calls: name => linesIn(join(root, name)),
    async waitCall(pred, what = 'claude call', ms = 5000) {
      const end = Date.now() + ms
      while (Date.now() < end) {
        const hit = linesIn(join(root, 'claude-calls')).findLast(pred)
        if (hit) return hit
        await sleep(25)
      }
      throw new Error(`timed out waiting for ${what}`)
    },
    /** @param {string} path a record as an export names it, such as approvals/x.json */
    async saved(path) {
      const text = readText(join(await exported(), path))
      return text ? JSON.parse(text) : undefined
    },
    exported,
    /** @param {string} path below the state folder @param {unknown} value */
    async save(path, value) {
      box.write(join(box.env.XDG_STATE_HOME, path), value)
      const { call } = client(sock)
      const r = await call('POST', '/v1/data/check')
      if (r.status !== 200) throw new Error(`not taken in: ${r.status} ${JSON.stringify(r.body)}`)
      if ((await call('GET', '/v1/data')).body.differences.length) await call('POST', '/v1/data/differences', { keep: 'files' })
    },
    addTodos: async (...added) => {
      const change = async body => {
        const r = await client(sock).call('POST', '/v1/todos/changes', body)
        if (r.status !== 200) throw new Error(`todo not changed: ${r.status} ${JSON.stringify(r.body)}`)
        return r.body.item.id
      }
      const ids = []
      for (const { filingError, ...item } of added) {
        const id = await change({ change: 'add', item: filingError ? { ...item, filing: { ...item.filing, pid: process.pid } } : item })
        if (filingError) await change({ change: 'giveUp', id, pid: process.pid, error: filingError })
        ids.push(id)
      }
      return ids
    },
    sock,
    close,
    /** @param {{ nodeArgs?: string[] }} [o] */
    async dominusd({ nodeArgs = [] } = {}) {
      const child = spawn(node, [...nodeArgs, join(CONF, 'daemon/dominusd.ts'), '--stay'], { env, stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.on('data', d => (stderr += d))
      children.add(child)
      const c = client(sock)
      for (let i = 0; i < 200 && child.exitCode === null; i++) {
        try {
          const snap = await c.get('/v1/snapshot')
          if (snap.status === 200 && snap.body.agents.length >= 5) return Object.assign(c, { child, stderr: () => stderr })
        } catch {}
        await sleep(100)
      }
      if (child.exitCode === null) throw new Error(`dominusd never listed the agents: ${stderr}`)
      await Promise.race([finished(child.stderr), sleep(LAST_WORDS_MS, undefined, { ref: false })])
      throw new Error(`dominusd exited ${child.exitCode}: ${stderr}`)
    },
    /** @param {{ whileOff?: () => void }} [o] what changes while the computer is off */
    async reboot({ whileOff = () => {} } = {}) {
      const run = dir('run', env)
      const login = () => readText(file('login', env))
      const before = login()
      if (!before) throw new Error('start dominusd before the reboot, or there is nothing to lose')
      for (const c of children) c.kill('SIGTERM')
      await Promise.all([...children].map(exited))
      children.clear()
      const unknown = [...readdirSync(box.runtime).filter(name => name !== basename(run)), ...unlisted(run)]
      if (unknown.length) throw new Error(`no entry in backend/core/contract.json says why losing these in a reboot is fine: ${unknown.join(', ')}`)
      endServers(root, env)
      agentProc.kill('SIGKILL')
      killGroup(monAgentProc.pid)
      await Promise.all([agentProc, monAgentProc].map(exited))
      changeJobs(root, list => {
        for (const j of list) delete j.pid
      })
      for (const name of readdirSync(box.runtime)) rmSync(join(box.runtime, name), { recursive: true })
      whileOff()
      agentProc = startAgentProc()
      env.E2E_AGENT_PID = String(agentProc.pid)
      made.agentPid = agentProc.pid
      const d = await made.dominusd()
      if (login() === before) throw new Error('the login did not change, so Dominus never sees that the computer restarted')
      return d
    },
  }
  return made
}

function readText(path, tidy = text => text.trim()) {
  try {
    return tidy(readFileSync(path, 'utf8'))
  } catch {
    return ''
  }
}

const linesIn = path =>
  readText(path, text => text.slice(0, text.lastIndexOf('\n') + 1))
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))

export function client(socketPath) {
  const tokenFile = join(dirname(socketPath), 'api.token')
  /** @returns {Record<string, string>} */
  const auth = () => {
    const token = readText(tokenFile)
    return token ? { authorization: `Bearer ${token}` } : {}
  }
  const call = (method, path, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))
      /** @type {Record<string, string | number>} */
      const given = { ...auth(), ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers }
      if (given.authorization === '') delete given.authorization
      const req = request(
        { socketPath, path, method, headers: given },
        res => {
          const parts = []
          res.on('data', d => parts.push(d))
          res.on('end', () => {
            const raw = Buffer.concat(parts)
            const type = res.headers['content-type'] ?? ''
            resolve({ status: res.statusCode, type, raw, body: type.includes('json') && raw.length ? JSON.parse(raw.toString()) : raw.toString() })
          })
        },
      )
      req.on('error', reject)
      if (data) req.write(data)
      req.end()
    })
  return {
    call,
    resetSetting: async key => {
      const row = (await call('GET', '/v1/settings')).body.sections.flatMap(x => x.rows).find(r => r.key === key)
      return call('PATCH', '/v1/settings', { [key]: row.default })
    },
    get: path => call('GET', path),
    post: (path, body = {}, headers) => call('POST', path, body, headers),
    /** @param {string} path */
    events(path = '/v1/events') {
      const events = []
      let buf = ''
      let res
      const req = request({ socketPath, path, headers: auth() }, r => {
        res = r
        r.on('data', d => {
          buf += d
          let at
          while ((at = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, at)
            buf = buf.slice(at + 2)
            const ev = /^event: (.+)$/m.exec(chunk)?.[1]
            const data = /^data: (.+)$/m.exec(chunk)?.[1]
            if (ev && data) events.push({ event: ev, data: JSON.parse(data) })
          }
        })
      })
      req.on('error', () => {})
      req.end()
      return {
        events,
        async until(pred, ms = 10000) {
          const end = Date.now() + ms
          while (Date.now() < end) {
            const hit = events.find(pred)
            if (hit) return hit
            await sleep(50)
          }
          throw new Error(`no such event in ${ms} ms: ${JSON.stringify(events.map(e => e.event))}`)
        },
        res: () => res,
        stop: () => {
          res?.destroy()
          req.destroy()
        },
      }
    },
  }
}
