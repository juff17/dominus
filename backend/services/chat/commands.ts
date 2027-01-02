import { spawn } from 'node:child_process'
import { errorMessage, logger } from '../../core/log.ts'
import { isRecord, rec, records, str } from '../../core/json.ts'
import { type InstalledSkill, installedSkills } from '../../core/skills.ts'
import type { Command, CommandList } from './api.ts'

const log = logger('chat')

const ASK_MS = 15_000
const FRESH_MS = 60_000
const MOST_FOLDERS = 20
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config']
const ASK = { type: 'control_request', request_id: 'commands', request: { subtype: 'initialize' } }
const NOT_FOR_YOU = /^\(removed\)|^Renamed to |sessions only\)$/

const BUILT_IN = 'Claude'
const TERMINAL_ONLY: readonly (readonly [string, string])[] = [
  ['resume', 'Continue another conversation'],
  ['rewind', 'Go back to an earlier point in the conversation'],
  ['permissions', 'Change which tools need permission'],
  ['memory', 'Edit the memory files'],
  ['hooks', 'Look at the hooks'],
  ['plugin', 'Manage plugins'],
  ['status', 'Show the version, model and account'],
  ['export', 'Save the conversation to a file or the clipboard'],
  ['help', 'Show help'],
]

const OWNER = /^\(([^)]+)\)\s+/

function commandOf(c: Record<string, unknown>): Command | null {
  const name = str(c.name)
  const said = str(c.description)
  if (!name || name.startsWith('_') || NOT_FOR_YOU.test(said)) return null
  const plugin = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
  const aliases = Array.isArray(c.aliases) ? c.aliases.filter((a): a is string => typeof a === 'string') : []
  return { name, what: plugin ? said.replace(OWNER, '') : said, args: str(c.argumentHint), from: plugin || (c.builtin === true ? BUILT_IN : ''), aliases }
}

function commandsIn(reply: unknown): Command[] | null {
  const r = rec(rec(reply).response)
  const inner = rec(r.response)
  if (!isRecord(reply) || reply.type !== 'control_response' || !Array.isArray(inner.commands)) return null
  const all = records(inner.commands).flatMap(c => commandOf(c) ?? [])
  const names = new Set(all.flatMap(c => [c.name, ...c.aliases]))
  const more = TERMINAL_ONLY.filter(([name]) => !names.has(name)).map(([name, what]) => ({ name, what, args: '', from: BUILT_IN, aliases: [] }))
  return [...all, ...more]
}

export function askClaude(claude: string, cwd: string, ms = ASK_MS): Promise<Command[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(claude, ARGS, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    let rest = ''
    const end = (f: () => void) => {
      clearTimeout(timer)
      child.kill()
      f()
    }
    const timer = setTimeout(() => end(() => reject(new Error('Claude Code did not list its commands in time'))), ms)
    child.on('error', err => end(() => reject(err)))
    child.on('exit', code => end(() => reject(new Error(`Claude Code ended with ${code} before it listed its commands`))))
    child.stdin.on('error', err => log.debug('command list not asked', { cwd, err: errorMessage(err) }))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (part: string) => {
      const lines = (rest + part).split('\n')
      rest = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.includes('"control_response"')) continue
        try {
          const found = commandsIn(JSON.parse(line))
          if (found) end(() => resolve(found))
        } catch (err) {
          end(() => reject(err instanceof Error ? err : new Error(String(err))))
        }
      }
    })
    child.stdin.write(`${JSON.stringify(ASK)}\n`)
  })
}

const onDisk = (skills: readonly InstalledSkill[]): Command[] => skills.map(s => ({ name: s.id, what: '', args: '', from: s.plugin, aliases: [] }))

type Kept = { at: number; list: Promise<CommandList>; isBusy: boolean; isPartial: boolean }
type CommandsWorld = { ask: (cwd: string) => Promise<Command[]>; skills: () => InstalledSkill[]; now: () => number }

export function commandLists({ ask, skills = installedSkills, now = Date.now }: Partial<CommandsWorld> & Pick<CommandsWorld, 'ask'>): (cwd: string) => Promise<CommandList> {
  const kept = new Map<string, Kept>()
  const read = (cwd: string, was?: Kept): Kept => {
    const k: Kept = { at: now(), isBusy: true, isPartial: true, list: Promise.resolve({ commands: [], isPartial: true }) }
    const asked = ask(cwd)
      .then(commands => ({ commands, isPartial: false }))
      .catch((err: unknown) => {
        log.warn('command list not read', { cwd, err: errorMessage(err) })
        k.at = Number.NEGATIVE_INFINITY
        return was ? was.list : { commands: onDisk(skills()), isPartial: true }
      })
      .finally(() => {
        k.isBusy = false
      })
    k.list = was && !was.isPartial ? was.list : asked
    void asked.then(found => {
      k.isPartial = found.isPartial
      k.list = Promise.resolve(found)
    })
    kept.delete(cwd)
    kept.set(cwd, k)
    for (const old of [...kept.keys()].slice(0, Math.max(0, kept.size - MOST_FOLDERS))) kept.delete(old)
    return k
  }
  return cwd => {
    const was = kept.get(cwd)
    const k = !was || (!was.isBusy && Math.abs(now() - was.at) > FRESH_MS) ? read(cwd, was) : was
    return k.list
  }
}
