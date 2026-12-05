// Decides the command, and startBg runs it for the hub, Todo, Tickets and
// Monitors.

import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { file as contractFile } from '../core/contract.ts'
import { skillCommand } from '../core/hub-skills.ts'
import { CONF } from '../core/paths.ts'
import { OWN_WORKTREE, SANDBOX } from '../core/prompts/shared.ts'
import { type Image, imageList, imagesLine, withoutImages } from '../core/images.ts'
import { oneLine } from '../core/plain.ts'
import { t } from '../core/text.ts'
import { HUB, type PromptId, compose, instructions, withTyped } from '../settings/prompts.ts'
import { load as settings } from '../settings/settings.ts'
import { short } from './text.ts'
import sandboxFile from './sandbox.json' with { type: 'json' }

// `model`, `mode` and `effort` are claude's --model, --permission-mode and
// --effort, left out at 'default'. `images` are those pasted into the
// prompt, which names each [Image #n] (core/images.ts). `sandbox` runs its
// shell commands in Claude Code's sandbox (sandbox.json), as Settings ask for
// New agent, todo hand-offs and tickets; `localSockets` lets it reach Unix
// sockets, as General › Allow local sockets does when left out.
type SpecBase = {
  cwd: string
  model?: string
  mode?: string
  effort?: string
  chrome?: boolean
  sandbox?: boolean
  localSockets?: boolean
  prompt?: string
  name?: string
  images?: Image[]
}
// `prompt` is what was typed, sent as typed. `hub` is sentences the code
// adds for this agent, sent before it with the worktree rule and your
// instructions.
export type TaskSpec = SpecBase & { kind: 'task'; worktree?: boolean; agent?: PromptId; hub?: string[] }
// `extra` goes on the skill's line after the target (pr-babysit's attach
// options). `lines` go after that line, one each, as the skill's SKILL.md
// reads them; a line may hold line breaks of its own. `typed` (a brief, what
// to watch for) goes last, as typed, under its label.
export type MonitorSpec = SpecBase & {
  kind: 'monitor'
  skill: MonitorId
  target: string
  extra?: string
  lines?: string[]
  typed?: { label: string; text: string }
}
// The agents Tickets (Alt+J) starts on a ticket: the worker builds it, the
// reviewer reviews its branch or PR, the tester runs the app and proves it.
export const Role = { Work: 'work', Review: 'review', Test: 'test' } as const
export type Role = (typeof Role)[keyof typeof Role]
export const ROLES: readonly Role[] = Object.values(Role)
// Each role's skill and the file of your instructions it gets.
export const ROLE_SKILL: Record<Role, string> = { work: 'ticket-work', review: 'review', test: 'test' }
export const ROLE_PROMPT: Record<Role, PromptId> = { work: 'ticket', review: 'review', test: 'test' }

// A ticket from Tickets: the prompt starts with the role's skill and the
// ticket's link, so the skill runs (a reviewer or tester also gets --fix or
// --feedback), then `lines` (the ticket's facts, services/tickets/tracker.ts
// factLines), one each, then your instructions for that role
// (~/.config/dominus/prompts/<ticket|review|test>.md). A tester always runs
// with --chrome, for the browser it tests in.
export type TicketSpec = SpecBase & { kind: 'ticket'; url: string; lines: string[]; role?: Role; fix?: boolean }
export type LaunchSpec = TaskSpec | MonitorSpec | TicketSpec

// Every agent runs in the background: `claude --bg`, which prints its id and
// returns. The hub opens it beside its list with `claude attach`.
// `refused` says why it mustn't start (sandboxRefusal); startInBackground
// doesn't then run it.
export type LaunchPlan = { cwd: string; argv: string[]; name: string; refused?: string }

export const slug = (s: string): string =>
  String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .slice(0, 5)
    .join('-')
    .slice(0, 40) || 'agent'

export type MonitorId = 'pr' | 'pipe' | 'logs'
export type MonitorSkill = {
  id: MonitorId
  skill: string
  args: (target: string) => string
  name: (target: string) => string
}

// The Monitors popup's (Alt+M) skills. `id` is also its Settings prefix
// (newAgent.<id>.model …), a name kept from when New agent started them.
export const MONITORS: MonitorSkill[] = [
  {
    id: 'pr',
    skill: 'pr-babysit',
    args: t => t,
    name: t => {
      const num = t.match(/(?:pull|merge_requests)\/(\d+)/)?.[1]
      return num ? `#${num}` : basename(t)
    },
  },
  {
    id: 'pipe',
    skill: 'pipeline-watch',
    args: t => t,
    name: t => `pipeline ${short(t.replace(/^https?:\/\/[^/]+\//, '').replace(/\/(-\/pipelines|actions\/runs)\//, ' #'), 40)}`,
  },
  {
    id: 'logs',
    skill: 'log-watcher',
    args: t => `watch ${t}`,
    name: t => short(t, 30),
  },
]
export const monitor = (id: string): MonitorSkill | undefined => MONITORS.find(m => m.id === id)

// Claude Code's strict sandbox, for agents that write code unattended: writes
// stay in the folder they start in, and secrets stay unreadable. Monitors
// never get it: their scripts call gh, glab and docker, which need your login
// and can't work in the sandbox. Sessions you start yourself don't load it.
export const SANDBOX_FILE = fileURLToPath(new URL('./sandbox.json', import.meta.url))

// What sandbox.json, a fixed file, can't say: this checkout, whose code runs
// unsandboxed (the hub, the tray, the approval scripts, the Plasma widget,
// the commit hooks, what install.sh and npm run), so an agent that rewrote
// it would run outside; and where a sandboxed agent's own scripts log, apart
// from the logs unsandboxed processes append to (one linked by an agent
// would carry its text into a file of yours). Every entry of the checkout is
// closed but .claude, where agents' worktrees are, and .git, which a commit
// in a worktree writes; of those, what runs or is read as settings is closed
// too. LIVE holds whether or not the folder can be read.
const LIVE = ['ghostty', 'hub-plugin', 'diagram-plugin', 'plasmoid', 'install', 'install.sh', 'desktop', 'package.json', 'node_modules', '.pre-commit-config.yaml', 'test.sh', 'tests']
const OPEN = ['.claude', '.git']
const CLOSED_INSIDE = ['.git/hooks', '.git/config', '.claude/settings.json', '.claude/settings.local.json']
const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p)
export function checkoutDenies(checkout: string): string[] {
  let names: string[] = []
  try {
    names = readdirSync(checkout).filter(n => !OPEN.includes(n))
  } catch {
    // An unreadable checkout: LIVE still holds.
  }
  // Only what's there: a deny on a path that isn't makes bubblewrap put an
  // empty file in its place while each command runs.
  return [...new Set([...LIVE, ...names]), ...CLOSED_INSIDE].map(n => join(checkout, n)).filter(p => existsSync(p))
}

// The sandbox lets an agent write the folder it starts in, and no list of
// what to keep closed in it holds for one that holds your home (home itself,
// the Default folder when none is set, or above it) or this checkout: links
// there lead into folders it may write, repos further down keep their hooks
// open, and git takes its config from wherever a .git it can rewrite says.
// Such an agent doesn't start: why, or null when it may.
export function sandboxRefusal(cwd: string, home = homedir(), checkout = real(dirname(CONF))): string | null {
  const at = real(resolve(cwd))
  const holds = (p: string) => at === p || p.startsWith(at.endsWith(sep) ? at : at + sep)
  if (holds(real(home))) return t('agents.sandbox.holdsHome', { path: at })
  if (holds(checkout)) return t('agents.sandbox.holdsCheckout', { path: at })
  return null
}

// A deny on a path that isn't there has bubblewrap put an empty file in its
// place while each sandboxed command runs: a writer then can't replace it
// (settings are saved by a rename), and a lock taker takes it for held. So
// what sandbox.json's denies name is made before a sandboxed agent starts,
// as what it is (prepareSandbox), and a lock, which only its taker makes, is
// left out while it isn't there: an agent that made one would only hold
// settings changes off until it's stale.
const MADE: Record<string, string | null> = {
  '~/.local/state/agent-hub/settings.json': '{}\n',
  '~/.local/state/agent-hub/keys.tmux.conf': '',
  '~/.local/state/agent-hub/api-tokens.json': '{ "tokens": [] }\n',
  '~/.local/state/agent-hub/tray.json': '{}\n',
  '~/.local/state/agent-hub/monitors': null,
  '~/.local/state/agent-hub/tickets': null,
  '~/.local/state/agent-hub/reviewed': null,
  '~/.local/state/agent-hub/logs': null,
  '~/.local/state/agent-hub/images': null,
  '~/.cache/ghostty-layout': null,
}
const inHome = (p: string, home = homedir()): string => (p.startsWith('~/') ? join(home, p.slice(2)) : p)

// Makes what's missing of MADE, never over what's there (O_EXCL). Ones it
// can't make are left to the deny as before; the reason goes to `warn`.
export function prepareSandbox(warn: (path: string, err: unknown) => void = () => {}, home = homedir()): void {
  for (const [p, body] of Object.entries(MADE)) {
    const path = inHome(p, home)
    if (existsSync(path)) continue
    try {
      if (body === null) mkdirSync(path, { recursive: true, mode: 0o700 })
      else {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(path, body, { flag: 'wx', mode: 0o600 })
      }
    } catch (err) {
      warn(path, err)
    }
  }
}

// sandbox.json keeps Unix sockets closed: one open would reach the layout's
// tmux servers, and through them run anything outside the sandbox. The
// settings go as JSON on the command line rather than a file, so nothing a
// sandboxed agent can write is read by the next one's claude. A second
// --settings file wouldn't do: claude reads only one.
export function sandboxSettings(localSockets: boolean): string {
  const s: typeof sandboxFile & { env: Record<string, string> } = structuredClone(sandboxFile)
  if (localSockets) s.sandbox.network = { ...s.sandbox.network, allowAllUnixSockets: true }
  const checkout = real(dirname(CONF))
  const lockThere = (p: string) => !p.endsWith('.lock') || existsSync(inHome(p))
  s.sandbox.filesystem.denyWrite = [...s.sandbox.filesystem.denyWrite.filter(lockThere), ...checkoutDenies(checkout)]
  s.env = { ...s.env, AGENT_HUB_SANDBOX_LOG_DIR: join(dirname(contractFile('logs', { ...process.env, AGENT_HUB_LOG_DIR: '' })), 'sandbox-logs') }
  return JSON.stringify(s)
}
export const SANDBOX_SETTINGS = sandboxSettings(false)

function options(spec: LaunchSpec): string[] {
  const opts: string[] = []
  const flags = [
    ['--model', spec.model],
    ['--permission-mode', spec.mode],
    ['--effort', spec.effort],
  ] as const
  for (const [flag, value] of flags) if (value && value !== 'default') opts.push(flag, value)
  if (spec.chrome || (spec.kind === 'ticket' && spec.role === Role.Test)) opts.push('--chrome')
  if (spec.sandbox && spec.kind !== 'monitor') opts.push('--settings', sandboxSettings(spec.localSockets ?? settings()['sandbox.localSockets']))
  return opts
}

function job(spec: LaunchSpec): { prompt: string; name: string } {
  const mon = spec.kind === 'monitor' ? monitor(spec.skill) : undefined
  if (spec.kind === 'monitor' && mon) {
    const target = spec.target.trim()
    const extra = spec.extra?.replace(/\s+/g, ' ').trim()
    const first = [`${skillCommand(mon.skill)} ${mon.args(target)}`.trim(), extra].filter(Boolean).join(' ')
    const name = spec.name || (mon.id === 'pipe' ? mon.name(target) : `monitor ${mon.name(target)}`)
    // Images pasted into a brief or a Watch for go after the hub's lines,
    // before what was typed.
    const images = imagesLine(imageList(spec.images))
    const head = [first, ...(spec.lines ?? []), images].filter(Boolean).join('\n')
    return { prompt: spec.typed ? withTyped(head, spec.typed.label, spec.typed.text) : head, name }
  }
  if (spec.kind === 'ticket') {
    const role = spec.role ?? Role.Work
    const own = [spec.sandbox && SANDBOX, oneLine(instructions(ROLE_PROMPT[role])).trim()].filter(Boolean).join(' ')
    const mode = role === Role.Work ? '' : spec.fix ? ' --fix' : ' --feedback'
    const prompt = [`${skillCommand(ROLE_SKILL[role])} ${spec.url.trim()}${mode}`, ...spec.lines, own && `${HUB} ${own}`].filter(Boolean).join('\n')
    return { prompt, name: spec.name || slug(spec.url) }
  }
  const typed = spec.prompt ?? ''
  // A name given is a slug already: the todo list's hand-off sends one.
  const name = spec.name || slug(withoutImages(typed))
  // The spec may come from a file, so its images are checked. Their paths
  // are the hub's words, so they go in its paragraph.
  const images = imagesLine(imageList(spec.images))
  const prompt = spec.kind === 'task' ? compose(spec.agent ?? 'task', typed, [spec.worktree && OWN_WORKTREE, spec.sandbox && SANDBOX, ...(spec.hub ?? []), images]) : typed.trim()
  return { prompt, name }
}

export function launch(spec: LaunchSpec): LaunchPlan {
  const opts = options(spec)
  const { prompt: told, name } = job(spec)
  // A prompt that starts with - would read as an option.
  const prompt = told.startsWith('-') ? ` ${told}` : told
  const refused = opts.includes('--settings') ? sandboxRefusal(spec.cwd) : null
  return { cwd: spec.cwd, argv: ['claude', '--bg', '--name', name, ...opts, prompt], name, ...(refused ? { refused } : {}) }
}

// What a claude --bg run left. claude prints the job's id and returns once
// the agent runs, so exit 0 means it's running; `out` is what it printed, on
// stdout and stderr. `error` is set when claude couldn't be run at all.
export type BgRun = { exit: number | null; out: string; error?: Error }
type Chunks = { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
export type BgChild = {
  stdout: Chunks
  stderr: Chunks
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
  unref(): void
}
export type BgSpawn = (cmd: string, args: string[], opts: { cwd: string; detached: true; stdio: ['ignore', 'pipe', 'pipe'] }) => BgChild

// claude --bg returns within seconds once the agent runs. One that hasn't
// after this is stuck (a login prompt it can't show, a hung service), and
// the screen stops saying it's starting.
export const BG_TIMEOUT_MS = 60_000

export class BgTimeout extends Error {}

// Runs plan with `claude` (the binary to run it with), detached, so the
// agent outlives the screen that started it. Never rejects: a spawn that
// throws, an 'error' and a run past `timeoutMs` all come back as `error`.
// A run that times out is left running, since it may yet start the agent.
export function startBg(spawn: BgSpawn, claude: string, plan: LaunchPlan, cwd = plan.cwd, timeoutMs = BG_TIMEOUT_MS): Promise<BgRun> {
  return new Promise(resolve => {
    let out = ''
    let settled = false
    const done = (r: BgRun) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(r)
    }
    const timer = setTimeout(() => done({ exit: null, out, error: new BgTimeout(`claude --bg gave no answer in ${Math.round(timeoutMs / 1000)}s`) }), timeoutMs)
    // Like the child, the wait mustn't keep a screen that's closing alive.
    timer.unref()
    let child: BgChild
    try {
      child = spawn(claude, plan.argv.slice(1), { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      done({ exit: null, out, error: err instanceof Error ? err : new Error(String(err)) })
      return
    }
    const collect = (b: Buffer | string) => {
      out += b.toString()
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    // A claude that couldn't be run (ENOENT) emits 'error', then 'close' with
    // nothing said: the error says why, once.
    child.on('error', error => done({ exit: null, out, error }))
    child.on('close', exit => done({ exit, out }))
    child.unref()
  })
}
