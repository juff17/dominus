import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const [what, before, current, envFile] = process.argv.slice(2)
const settingsFile = join(process.env.HOME, '.local/state/agent-hub/settings.json')
const run = join(process.env.XDG_RUNTIME_DIR, 'agent-hub')

const CHANGED = {
  'general.folder': '/tmp',
  'hub.restartStopped': true,
  'monitors.githubPoll': 300,
  'monitors.githubHosts': ['github.com', 'github.example.com'],
  'newAgent.task.model': 'sonnet',
  'tickets.findRepo': false,
}
const ENV = `# release test\nJIRA_SITE=https://release-test.invalid\nJIRA_EMAIL="tester@example.com"\nMY_OWN_LINE='kept as it is'\n`

function api(method, path, body) {
  const token = readFileSync(join(run, 'api.token'), 'utf8').trim()
  return new Promise((resolve, reject) => {
    const headers = { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }
    const req = request({ socketPath: join(run, 'api.sock'), method, path, headers }, async res => {
      let text = ''
      for await (const part of res) text += part
      if (res.statusCode === 200) resolve(JSON.parse(text))
      else reject(new Error(`${method} ${path} answered ${res.statusCode}: ${text}`))
    })
    req.on('error', reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

const settings = async () => Object.fromEntries((await api('GET', '/v1/settings')).sections.flatMap(s => s.rows.filter(r => 'value' in r).map(r => [r.key, r.value])))
const todoCli = (...args) => execFileSync(process.execPath, [join(current, 'backend/bin/dominus-todo'), ...args], { encoding: 'utf8', timeout: 60_000 })
const todos = () => JSON.parse(todoCli('list', '--all', '--done', '--json'))
const now = async () => ({ settings: await settings(), todos: todos(), env: existsSync(envFile) ? `mode ${(statSync(envFile).mode & 0o777).toString(8)}\n${readFileSync(envFile, 'utf8')}` : null })

const differences = (was, is) =>
  Object.keys(was)
    .filter(k => !isDeepStrictEqual(was[k], is?.[k]))
    .map(k => `${k}: was ${JSON.stringify(was[k])}, is ${JSON.stringify(is?.[k])}`)

if (what === 'seed') {
  await api('PATCH', '/v1/settings', CHANGED)
  todoCli('add', '--dir', 'none', '--type', 'review', '--note', 'line one\nline two', 'Keep me through an update')
  todoCli('add', '--dir', 'none', 'Done before the update')
  const done = todos().find(t => t.title === 'Done before the update')
  todoCli('done', done.id)
  mkdirSync(dirname(envFile), { recursive: true })
  writeFileSync(envFile, ENV)
  chmodSync(envFile, 0o600)
  const saved = await now()
  const missed = differences(CHANGED, saved.settings)
  if (missed.length) throw new Error(`settings didn't save: ${missed.join('; ')}`)
  if (saved.todos.length !== 2) throw new Error(`${saved.todos.length} todos were saved, not 2`)
  const inFile = Object.keys(JSON.parse(readFileSync(settingsFile, 'utf8')))
  const own = Object.fromEntries(Object.entries(saved.settings).filter(([key]) => inFile.includes(key)))
  writeFileSync(before, JSON.stringify({ ...saved, own }))
} else if (what === 'use') {
  todoCli('add', '--dir', 'none', 'Made after the update')
  writeFileSync(before, JSON.stringify({ ...JSON.parse(readFileSync(before, 'utf8')), todos: todos() }))
} else {
  const was = JSON.parse(readFileSync(before, 'utf8'))
  const is = await now()
  const wrong = [
    ...differences(what === 'rolled-back' ? was.settings : was.own, is.settings).map(d => `setting ${d}`),
    ...was.todos.flatMap(t => differences(t, is.todos.find(i => i.id === t.id)).map(d => `todo ${t.id} ${d}`)),
    ...(is.todos.length === was.todos.length ? [] : [`todos: ${was.todos.length} before, ${is.todos.length} now`]),
    ...differences({ '.env': was.env }, { '.env': is.env }),
  ]
  for (const line of wrong) console.error(`  ${line}`)
  if (wrong.length) process.exitCode = 1
}
