import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { isRecord, maybeNum, maybeStr, readJsonFile, str, writeAtomic } from '../../core/json.ts'
import { type Logger, errCode, errorMessage } from '../../core/log.ts'
import { CoderId, isSessionId } from './coder.ts'

export type HostJob = {
  id: string
  coder: CoderId
  sessionId: string
  cwd: string
  name: string
  nameSource?: string
  program: string
  args: string[]
  prompt?: string
  rules?: string
  settings?: string
  startedAt: number
  endedAt?: number
  exitCode?: number | null
  stoppedByUser?: boolean
  hasStarted?: boolean
  worktreePath?: string
  worktreeBranch?: string
}

export const newJobId = (): string => randomBytes(4).toString('hex')
export const newSessionId = (): string => randomUUID()

const jobFile = (dir: string, id: string): string => join(dir, `${id}.json`)
const jobFilesDir = (dir: string, id: string): string => join(dir, id)

const validJobId = (id: string): boolean => isSessionId(id)

function toHostJob(v: unknown): HostJob | null {
  if (!isRecord(v)) return null
  const id = str(v.id)
  const sessionId = str(v.sessionId)
  const coder = v.coder === CoderId.Antigravity ? CoderId.Antigravity : v.coder === CoderId.Claude ? CoderId.Claude : null
  const program = str(v.program)
  const cwd = str(v.cwd)
  if (!coder || !id || !validJobId(id) || !sessionId || !isSessionId(sessionId) || !program || !cwd) return null
  const args = Array.isArray(v.args) ? v.args.filter((x): x is string => typeof x === 'string') : []
  return {
    id,
    coder,
    sessionId,
    cwd,
    name: str(v.name),
    ...(maybeStr(v.nameSource) ? { nameSource: maybeStr(v.nameSource) } : {}),
    program,
    args,
    ...(maybeStr(v.prompt) !== undefined ? { prompt: maybeStr(v.prompt) } : {}),
    ...(maybeStr(v.rules) !== undefined ? { rules: maybeStr(v.rules) } : {}),
    ...(maybeStr(v.settings) !== undefined ? { settings: maybeStr(v.settings) } : {}),
    startedAt: maybeNum(v.startedAt) ?? 0,
    ...(maybeNum(v.endedAt) !== undefined ? { endedAt: maybeNum(v.endedAt) } : {}),
    ...(typeof v.exitCode === 'number' || v.exitCode === null ? { exitCode: v.exitCode } : {}),
    ...(v.stoppedByUser === true ? { stoppedByUser: true } : {}),
    ...(v.hasStarted === true ? { hasStarted: true } : {}),
    ...(maybeStr(v.worktreePath) ? { worktreePath: maybeStr(v.worktreePath) } : {}),
    ...(maybeStr(v.worktreeBranch) ? { worktreeBranch: maybeStr(v.worktreeBranch) } : {}),
  }
}

export function saveHostJob(dir: string, job: HostJob): void {
  mkdirSync(dir, { recursive: true })
  writeAtomic(jobFile(dir, job.id), JSON.stringify(job))
}

export function readHostJob(dir: string, id: string, log: Pick<Logger, 'warn'>): HostJob | null {
  if (!validJobId(id)) return null
  const path = jobFile(dir, id)
  const raw = readJsonFile(path, log, 'host job unreadable')
  if (raw === undefined) return null
  const job = toHostJob(raw)
  if (!job) log.warn('host job invalid', { id, path })
  return job
}

export function listHostJobs(dir: string, log: Pick<Logger, 'warn'>): HostJob[] {
  let names: string[] = []
  try {
    names = readdirSync(dir).filter(n => n.endsWith('.json'))
  } catch (err) {
    if (errCode(err) !== 'ENOENT') log.warn('host jobs folder unreadable', { path: dir, err: errorMessage(err) })
    return []
  }
  const jobs: HostJob[] = []
  for (const name of names) {
    const id = name.slice(0, -'.json'.length)
    const job = readHostJob(dir, id, log)
    if (job) jobs.push(job)
  }
  return jobs
}

export function updateHostJob(dir: string, id: string, patch: Partial<Pick<HostJob, 'endedAt' | 'exitCode' | 'stoppedByUser' | 'hasStarted' | 'sessionId' | 'worktreePath'>>, log: Pick<Logger, 'warn'>): HostJob | null {
  const current = readHostJob(dir, id, log)
  if (!current) return null
  const next: HostJob = { ...current, ...patch, id: current.id }
  saveHostJob(dir, next)
  return next
}

export function removeHostJob(dir: string, id: string): void {
  if (!validJobId(id)) return
  rmSync(jobFile(dir, id), { force: true })
  rmSync(jobFilesDir(dir, id), { recursive: true, force: true })
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

type SplitClaudeArgv = {
  args: string[]
  prompt?: string
  rules?: string
  settings?: string
  sessionId?: string
  name?: string
}

const VALUE_FLAGS = new Set(['--model', '--permission-mode', '--mode', '--effort', '--name', '--resume', '--conversation', '--session-id', '--append-system-prompt', '--append-system-prompt-file', '--settings', '--tools', '--add-dir', '-i'])

export function splitClaudeArgv(argv: readonly string[]): SplitClaudeArgv {
  const rest = argv[0] === 'claude' || argv[0] === 'agy' ? argv.slice(1) : argv
  const args: string[] = []
  let rules: string | undefined
  let settings: string | undefined
  let sessionId: string | undefined
  let name: string | undefined
  const positional: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i]
    if (tok === '--bg') continue
    if (tok === '--append-system-prompt' && i + 1 < rest.length) {
      rules = rest[++i]
      continue
    }
    if (tok === '--settings' && i + 1 < rest.length) {
      settings = rest[++i]
      continue
    }
    if (tok === '--session-id' && i + 1 < rest.length) {
      sessionId = rest[++i]
      continue
    }
    if ((tok === '--resume' || tok === '--conversation') && i + 1 < rest.length) {
      sessionId = rest[++i]
      continue
    }
    if (tok === '-i' && i + 1 < rest.length) {
      positional.push(rest[++i])
      continue
    }
    if (tok === '--name' && i + 1 < rest.length) {
      name = rest[++i]
      args.push(tok, name)
      continue
    }
    if (VALUE_FLAGS.has(tok) && i + 1 < rest.length) {
      args.push(tok, rest[++i])
      continue
    }
    if (tok.startsWith('-')) {
      args.push(tok)
      continue
    }
    positional.push(tok)
  }
  const prompt = positional.length ? positional.join(' ') : undefined
  return { args, ...(prompt !== undefined ? { prompt } : {}), ...(rules !== undefined ? { rules } : {}), ...(settings !== undefined ? { settings } : {}), ...(sessionId ? { sessionId } : {}), ...(name ? { name } : {}) }
}

export function writeJobScript(dir: string, job: HostJob, resume: boolean, includePrompt = !resume): string {
  const files = jobFilesDir(dir, job.id)
  mkdirSync(files, { recursive: true })
  const args: string[] = []
  const envLines: string[] = ['unset TMUX TMUX_PANE', `export DOMINUS_JOB_DIR=${shellQuote(files)}`]
  if (job.coder === CoderId.Antigravity) {
    if (resume) args.push('--conversation', job.sessionId)
    args.push(...job.args)
    if (job.rules !== undefined) {
      const rulesPath = join(files, 'rules.txt')
      writeAtomic(rulesPath, job.rules)
      envLines.push(`export DOMINUS_RULES_FILE=${shellQuote(rulesPath)}`)
    }
    if (job.settings !== undefined) {
      try {
        const parsed = JSON.parse(job.settings)
        if (isRecord(parsed) && isRecord(parsed.env)) {
          for (const [k, v] of Object.entries(parsed.env)) {
            if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string') envLines.push(`export ${k}=${shellQuote(v)}`)
          }
        }
      } catch (err) {
        throw new Error(`invalid settings json for ${job.id}: ${errorMessage(err)}`)
      }
    }
    let promptLine = ''
    if (includePrompt && job.prompt !== undefined && job.prompt !== '') {
      const promptPath = join(files, 'prompt.txt')
      writeAtomic(promptPath, job.prompt)
      promptLine = ` -i "$(cat ${shellQuote(promptPath)})"`
    }
    const scriptPath = join(files, 'launch.sh')
    const quoted = [job.program, ...args].map(shellQuote).join(' ')
    writeAtomic(scriptPath, `#!/bin/sh\n${envLines.join('\n')}\nexec ${quoted}${promptLine}\n`, 0o700)
    return scriptPath
  }
  if (resume) args.push('--resume', job.sessionId)
  else args.push('--session-id', job.sessionId)
  args.push(...job.args)
  if (job.rules !== undefined) {
    const rulesPath = join(files, 'rules.txt')
    writeAtomic(rulesPath, job.rules)
    args.push('--append-system-prompt-file', rulesPath)
  }
  if (job.settings !== undefined) {
    const settingsPath = join(files, 'settings.json')
    writeAtomic(settingsPath, job.settings)
    args.push('--settings', settingsPath)
  }
  let promptLine = ''
  if (includePrompt && job.prompt !== undefined && job.prompt !== '') {
    const promptPath = join(files, 'prompt.txt')
    writeAtomic(promptPath, job.prompt)
    promptLine = ` "$(cat ${shellQuote(promptPath)})"`
  }
  const scriptPath = join(files, 'launch.sh')
  const quoted = [job.program, ...args].map(shellQuote).join(' ')
  writeAtomic(scriptPath, `#!/bin/sh\n${envLines.join('\n')}\nexec ${quoted}${promptLine}\n`, 0o700)
  return scriptPath
}
