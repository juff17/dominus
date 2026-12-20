import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { isRecord, readJson, readJsonFile, records, str, writeAtomic } from '../core/json.ts'
import { errorMessage, logger } from '../core/log.ts'
import { withFileLock } from '../core/state-file.ts'
import { t } from '../core/text.ts'
import { type Keyring, systemKeyring } from './keyring.ts'

const log = logger('environments')

const Store = { Keyring: 'keyring', File: 'file' } as const
type Store = (typeof Store)[keyof typeof Store]
type Plain = { name: string; value: string; isSecret: false }
type Kept = { name: string; isSecret: true; store: Store }
type Variable = Plain | Kept
type Environment = { id: string; name: string; instructions: string; variables: Variable[] }

type EnvironmentView = { id: string; name: string; instructions: string; variables: ({ name: string; value: string; isSecret: false } | { name: string; isSecret: true })[] }
type EnvironmentsView = { environments: EnvironmentView[]; store: Store; hasKeyring: boolean }
export type VariableInput = { name: string; value?: string; isSecret: boolean; from?: string }
export type EnvironmentInput = { name: string; instructions: string; variables: VariableInput[] }
type Value = { name: string; value: string; isSecret: boolean }
type FilledEnvironment = { id: string; name: string; instructions: string; values: Value[] }

export class EnvironmentProblem extends Error {
  field: string
  constructor(field: string, message: string) {
    super(message)
    this.field = field
  }
}

const NAME_MAX = 40
const INSTRUCTIONS_MAX = 4000
const VALUE_MAX = 8192
const VARIABLES_MAX = 50
const ENVIRONMENTS_MAX = 100
const SECRET_MIN = 4

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const RESERVED = /^(PATH|HOME|SHELL|USER|IFS|ENV|BASH_ENV|NODE_OPTIONS|PYTHONPATH|LD_.*|DYLD_.*|DOMINUS_.*|AGENT_HUB_.*|CLAUDE.*|PLAYWRIGHT_.*|XDG_.*)$/i

const configDir = (): string => join(process.env.XDG_CONFIG_HOME || join(process.env.HOME || homedir(), '.config'), 'dominus')
export const environmentsFile = (): string => join(configDir(), 'environments.json')
export const secretsFile = (file = environmentsFile()): string => join(dirname(file), 'environment-secrets.json')

const accountOf = (id: string, name: string): string => `test-env:${id}:${name}`

function variableOf(v: Record<string, unknown>): Variable[] {
  const name = str(v.name)
  if (!VARIABLE.test(name)) return []
  if (v.isSecret === true) return [{ name, isSecret: true, store: v.store === 'keyring' ? Store.Keyring : Store.File }]
  return [{ name, value: str(v.value), isSecret: false }]
}

function parse(v: unknown): Environment[] {
  if (!isRecord(v)) return []
  return records(v.environments).flatMap(e => {
    const id = str(e.id)
    return /^[0-9a-f]{12}$/.test(id) ? [{ id, name: str(e.name), instructions: str(e.instructions), variables: records(e.variables).flatMap(variableOf) }] : []
  })
}

let system: Keyring | null | undefined
const keyringNow = (): Keyring | null => (system === undefined ? (system = systemKeyring()) : system)

export type Place = { file?: string; keyring?: Keyring | null }

function open({ file = environmentsFile(), keyring = keyringNow() }: Place) {
  const fileSecrets = (): Record<string, string> => {
    const v = readJsonFile(secretsFile(file), log, 'environment secrets unreadable')
    const out: Record<string, string> = Object.create(null)
    if (isRecord(v)) for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x
    return out
  }
  const changeFile = (change: (all: Record<string, string>) => void): void => {
    const all = fileSecrets()
    change(all)
    writeAtomic(secretsFile(file), `${JSON.stringify(all, null, 2)}\n`, 0o600)
  }
  return {
    file,
    store: (keyring ? Store.Keyring : Store.File) as Store,
    list(): Environment[] {
      const r = readJson(file)
      if (!r.found && !r.missing) throw new Error(t('environments.unreadable', { path: file, err: errorMessage(r.err) }))
      return r.found ? parse(r.value) : []
    },
    write: (environments: Environment[]): void => writeAtomic(file, `${JSON.stringify({ environments }, null, 2)}\n`, 0o600),
    get: (id: string, v: Kept): string | null => (v.store === Store.Keyring ? (keyring?.get(accountOf(id, v.name)) ?? null) : (fileSecrets()[accountOf(id, v.name)] ?? null)),
    keep(id: string, env: string, name: string, value: string): Store {
      if (keyring?.set(accountOf(id, name), `Dominus ${env} ${name}`, value)) return Store.Keyring
      changeFile(all => {
        all[accountOf(id, name)] = value
      })
      return Store.File
    },
    forget(id: string, v: Kept): void {
      if (v.store === Store.Keyring) keyring?.clear(accountOf(id, v.name))
      else
        changeFile(all => {
          delete all[accountOf(id, v.name)]
        })
    },
  }
}

const viewOf = (e: Environment): EnvironmentView => ({ id: e.id, name: e.name, instructions: e.instructions, variables: e.variables.map(v => (v.isSecret ? { name: v.name, isSecret: true } : { name: v.name, value: v.value, isSecret: false })) })

export function listEnvironments(place: Place = {}): EnvironmentsView {
  const at = open(place)
  const all = at.list()
  const inFile = all.some(e => e.variables.some(v => v.isSecret && v.store === Store.File))
  return { environments: all.map(viewOf), store: inFile ? Store.File : at.store, hasKeyring: at.store === Store.Keyring }
}

function valueProblem(v: VariableInput, value: string): string | null {
  if (value.length > VALUE_MAX) return t('environments.valueLong', { name: v.name, max: VALUE_MAX })
  if (/[\r\n\0]/.test(value)) return t('environments.valueLines', { name: v.name })
  if (!v.isSecret) return null
  if (value.length < SECRET_MIN) return t('environments.secretShort', { name: v.name, min: SECRET_MIN })
  if (value !== value.trim()) return t('environments.secretSpace', { name: v.name })
  if (["'", '"', '`'].every(q => value.includes(q))) return t('environments.secretQuotes', { name: v.name })
  return null
}

function check(input: EnvironmentInput, others: readonly Environment[]): EnvironmentInput {
  const name = input.name.trim()
  if (!name) throw new EnvironmentProblem('name', t('environments.noName'))
  if (name.length > NAME_MAX || /[\p{Cc}]/u.test(name)) throw new EnvironmentProblem('name', t('environments.badName', { max: NAME_MAX }))
  if (others.some(e => e.name.toLowerCase() === name.toLowerCase())) throw new EnvironmentProblem('name', t('environments.nameTaken', { name }))
  if (input.instructions.length > INSTRUCTIONS_MAX) throw new EnvironmentProblem('instructions', t('environments.instructionsLong', { max: INSTRUCTIONS_MAX }))
  if (input.variables.length > VARIABLES_MAX) throw new EnvironmentProblem('variables', t('environments.tooManyVariables', { max: VARIABLES_MAX }))
  const seen = new Set<string>()
  for (const [i, v] of input.variables.entries()) {
    const field = `variables[${i}]`
    if (!v.name.trim()) throw new EnvironmentProblem(field, t('environments.noVariable'))
    if (!VARIABLE.test(v.name)) throw new EnvironmentProblem(field, t('environments.badVariable', { name: v.name }))
    if (RESERVED.test(v.name)) throw new EnvironmentProblem(field, t('environments.reserved', { name: v.name }))
    if (seen.has(v.name)) throw new EnvironmentProblem(field, t('environments.variableTwice', { name: v.name }))
    seen.add(v.name)
  }
  return { ...input, name, instructions: input.instructions.replace(/\r\n?/g, '\n').trim() }
}

export function saveEnvironment(id: string | null, input: EnvironmentInput, place: Place = {}): EnvironmentView | null {
  const at = open(place)
  return withFileLock(at.file, () => {
    const all = at.list()
    const was = id ? all.find(e => e.id === id) : undefined
    if (id && !was) return null
    if (!was && all.length >= ENVIRONMENTS_MAX) throw new EnvironmentProblem('name', t('environments.tooMany', { max: ENVIRONMENTS_MAX }))
    const next = check(input, all.filter(e => e !== was))
    const envId = was?.id ?? randomBytes(6).toString('hex')
    const before = new Map(was?.variables.map(v => [v.name, v]))
    const planned = next.variables.map((v, i) => {
      const old = before.get(v.from ?? v.name)
      if (v.isSecret && v.value === undefined && old?.isSecret && old.name === v.name && old.store === at.store) return { v, kept: old }
      const value = v.value ?? (old ? (old.isSecret ? (v.isSecret ? at.get(envId, old) : null) : old.value) : v.isSecret ? null : '')
      if (value === null) throw new EnvironmentProblem(`variables[${i}]`, t('environments.noValue', { name: v.name }))
      const problem = valueProblem(v, value)
      if (problem) throw new EnvironmentProblem(`variables[${i}]`, problem)
      return { v, value }
    })
    const variables = planned.map((p): Variable => {
      if (p.kept) return p.kept
      if (!p.v.isSecret) return { name: p.v.name, value: p.value, isSecret: false }
      return { name: p.v.name, isSecret: true, store: at.keep(envId, next.name, p.v.name, p.value) }
    })
    const saved: Environment = { id: envId, name: next.name, instructions: next.instructions, variables }
    at.write(was ? all.map(e => (e === was ? saved : e)) : [...all, saved])
    for (const old of was?.variables ?? []) {
      if (!old.isSecret) continue
      const now = variables.find(v => v.name === old.name)
      if (!now?.isSecret || now.store !== old.store) at.forget(envId, old)
    }
    log.info('environment saved', { id: envId, n: variables.length, secrets: variables.filter(v => v.isSecret).length, store: at.store })
    return viewOf(saved)
  })
}

export function removeEnvironment(id: string, place: Place = {}): boolean {
  const at = open(place)
  return withFileLock(at.file, () => {
    const all = at.list()
    const was = all.find(e => e.id === id)
    if (!was) return false
    at.write(all.filter(e => e !== was))
    for (const v of was.variables) if (v.isSecret) at.forget(id, v)
    log.info('environment removed', { id })
    return true
  })
}

export function fillEnvironment(id: string, place: Place = {}): FilledEnvironment | { gone: true } | { missing: string; name: string } {
  const at = open(place)
  const e = at.list().find(x => x.id === id)
  if (!e) return { gone: true }
  const values: Value[] = []
  for (const v of e.variables) {
    const value = v.isSecret ? at.get(id, v) : v.value
    if (value === null) return { missing: v.name, name: e.name }
    values.push({ name: v.name, value, isSecret: v.isSecret })
  }
  return { id, name: e.name, instructions: e.instructions, values }
}
