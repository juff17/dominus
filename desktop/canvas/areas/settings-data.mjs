import { ok, go, sample, HOME } from '../world.mjs'

const CONFIG = '/home/dev/.config/dominus'
export const ENV_FILE = `${CONFIG}/.env`
export const at = id => go({ screen: 'settings', id })

export const rowOf = (w, key) => w.settings.sections.flatMap(s => s.rows).find(r => r.key === key)

export const patched = ({ body, w }) => {
  for (const [k, v] of Object.entries(body)) w.setting(k, v)
  return ok(structuredClone(w.settings))
}

export const jiraLogin = (o = {}) => ({ file: ENV_FILE, site: 'https://acme.atlassian.net', email: 'dev@acme.dev', kind: 'scoped', isTokenSet: true, fromEnv: [], store: 'keyring', hasKeyring: true, ...o })
export const NO_JIRA = { site: '', email: '', isTokenSet: false, store: 'none' }

export const login = (cli, host, o = {}) => {
  const argv = cli === 'gh' ? ['gh', 'auth', 'login', '--hostname', host] : ['glab', 'auth', 'login', '--use-keyring', '--hostname', host]
  const l = { cli, host, state: 'in', account: 'dev', source: 'keyring', envVar: '', missingScopes: [], err: '', at: 1, ...o }
  return {
    ...l,
    argv,
    command: argv.join(' '),
    scopesArgv: cli === 'gh' && l.missingScopes.length ? ['gh', 'auth', 'refresh', '--hostname', host, ...l.missingScopes.flatMap(s => ['-s', s])] : [],
    install: cli === 'gh' ? 'https://github.com/cli/cli#installation' : 'https://gitlab.com/gitlab-org/cli#installation',
    isEnterprise: cli === 'gh' && host !== 'github.com',
  }
}
export const logins = (...list) => ok({ logins: list })

export const dictation = (isOn, state = 'missing', percent = 0, err = '') => ok({ isOn, model: { state, percent, err } })

export const prompts = (custom = {}) => {
  const p = sample('prompts')
  for (const x of p.prompts) {
    x.path = `${CONFIG}/prompts/${x.id}.md`
    if (x.id in custom) Object.assign(x, { body: custom[x.id], custom: true })
  }
  return ok(p)
}

const FOLDERS = {
  '/': ['bin', 'etc', 'home', 'opt', 'usr', 'var'].map(name => ({ name, isRepoRoot: false, hasFolders: true })),
  '/home/dev/': [['Documents', 0, 1], ['Downloads', 0, 0], ['projects', 0, 1]].map(([name, r, h]) => ({ name, isRepoRoot: !!r, hasFolders: !!h })),
  '/home/dev/projects/': [['api', 1, 1], ['billing', 1, 1], ['docs', 1, 1], ['infra', 1, 1], ['notes', 0, 0], ['web', 1, 1]].map(([name, r, h]) => ({ name, isRepoRoot: !!r, hasFolders: !!h })),
  '/usr/bin/': [],
  '/home/dev/projects/notes/': [],
  '/home/dev/.kube/': [{ name: 'cache', isRepoRoot: false, hasFolders: true }],
}
const FILES = {
  '/usr/bin/': ['alacritty', 'ghostty', 'gnome-terminal', 'kitty', 'konsole', 'wezterm', 'xterm'],
  '/home/dev/.kube/': ['config', 'config.staging'],
}
export const inside = ({ query }) => {
  const asked = query.get('path') ?? ''
  const full = asked.replace(/^~/, '/home/dev')
  const path = full.endsWith('/') ? full : `${full}/`
  const files = query.get('files')
  const folders = FOLDERS[path]
  if (path === '/root/') return ok({ path: asked, exists: true, isReadable: false, folders: [], ...(files ? { files: [] } : {}) })
  if (!folders) return ok({ path: asked, exists: false, isReadable: false, folders: [], ...(files ? { files: [] } : {}) })
  return ok({ path: asked, exists: true, isReadable: true, folders, ...(files ? { files: (FILES[path] ?? []).map(name => ({ name })) } : {}) })
}

export const FIELDS = () => {
  const f = sample('tickets_fields')
  const choice = (id, name, required, options) => ({ id, name, required, multi: false, kind: 'choice', options: options.map((n, i) => ({ id: String(i + 1), name: n })) })
  f.types[0].fields = [
    { id: 'customfield_10001', name: 'Team', required: false, multi: false, options: [], kind: 'team' },
    choice('customfield_10050', 'Sprint Team', true, ['Billing', 'Checkout', 'Platform']),
    choice('customfield_10061', 'Work type', false, ['Feature', 'Bug', 'Upkeep']),
    choice('customfield_10072', 'Release', false, ['2026.12', '2027.1']),
  ]
  f.teams = [{ id: '36885b3c-1bf0-4f85-a357-c5b858c31de4', name: 'Checkout' }, { id: '7c0b2f5e-5d0a-4d0e-9f0a-1b2c3d4e5f60', name: 'Platform' }]
  return f
}
export const BOARDS = [{ id: '42', name: 'Checkout sprint', project: 'ENG' }, { id: '57', name: 'Platform sprint', project: 'ENG' }, { id: '61', name: 'Docs kanban', project: 'DOC' }]

export function world(w) {
  w.setting('general.homePage', 'board')
  w.setting('general.tray', true)
  w.setting('general.folder', HOME)
  w.setting('monitors.githubPoll', 60)
  w.setting('monitors.gitlabPoll', 120)
  w.setting('monitors.gitlabHosts', ['gitlab.acme.dev'])
  w.setting('jira.board', '42')
  w.setting('jira.boardName', 'Checkout sprint')
  Object.assign(w.replies, {
    'PATCH /v1/settings': patched,
    'GET /v1/jira': ok(jiraLogin()),
    'GET /v1/logins': logins(login('gh', 'github.com'), login('glab', 'gitlab.acme.dev')),
    'GET /v1/prompts': prompts(),
    'GET /v1/folders/inside': inside,
    'GET /v1/tickets/boards': ok({ boards: BOARDS }),
    'GET /v1/tickets/fields': ok(FIELDS()),
    'POST /v1/tickets/refresh': ok({ isOk: true, message: '' }),
    'GET /v1/environments': ok({ environments: [], store: 'keyring', hasKeyring: true }),
  })
}

export const main = 'main.main'
export const setting = key => `[data-setting="${key}"]`
export const fact = id => `[data-setting-fact="${id}"]`
export const promptRow = id => `[data-prompt="${id}"]`

const measure = async t => {
  if (!process.env.DS_MEASURE) return
  const n = await t.page.evaluate(() => {
    const m = document.querySelector('main.main')
    const bottom = e => (e ? e.getBoundingClientRect().bottom : 0)
    return Math.ceil(Math.max(bottom(m.lastElementChild) + 22, bottom(document.querySelector('aside.side').lastElementChild) + 18))
  })
  console.log('MEASURE', t.page.url().match(/id%22%3A%22(\w+)/)?.[1], n)
}
export const whole = (id, section, height, o) => ({ id, hash: at(section), size: [1440, height], ...o, act: async t => { await o.act?.(t); await measure(t) } })
export const pinMenu = async t => {
  await t.settle(200)
  await t.page.evaluate(() => {
    const m = document.querySelector('.folder-menu')
    const r = m.getBoundingClientRect()
    Object.assign(m.style, { positionTryFallbacks: 'none', positionAnchor: 'auto', margin: '0', inset: 'auto', top: `${r.top}px`, left: `${r.left}px`, width: `${r.width}px` })
  })
}

export const fitToast = async t => {
  const toast = t.page.locator('[data-testid=toast]')
  await toast.waitFor()
  await toast.evaluate(e => { e.style.width = `${Math.ceil(e.getBoundingClientRect().width)}px` })
}
export const toastBoard = (id, title, when, o) => ({ id, title, when, clip: '[data-testid=toast]', ...o, act: async t => { await o.act(t); await fitToast(t) } })
export const leave = t => t.page.evaluate(() => document.activeElement.blur())
export const refuse = message => ({ 'PATCH /v1/settings': { status: 422, type: 'application/problem+json', body: { title: message, errors: [{ field: 'value', message }] } } })
