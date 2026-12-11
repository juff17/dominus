import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { readTextFile, writeAtomic } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { oneLine } from '../core/plain.ts'
import { GENERAL } from '../core/prompts/shared.ts'

const log = logger('settings')

export const promptsDir = (): string =>
  process.env.AGENT_HUB_PROMPTS || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dominus', 'prompts')

export const AGENTS = ['task', 'todo-handoff', 'ticket', 'review', 'test'] as const
export type PromptId = (typeof AGENTS)[number]

export const PROMPTS = ['general', ...AGENTS] as const
export type PromptFile = (typeof PROMPTS)[number]

export const fileOf = (id: PromptFile): string => join(promptsDir(), `${id}.md`)

export const defaultOf = (id: PromptFile): string => (id === 'general' ? GENERAL : '')

export const bodyOf = (id: PromptFile): string => readTextFile(fileOf(id), log, 'prompt file unreadable') ?? defaultOf(id)

export type PromptView = { id: PromptFile; path: string; body: string; default: string; custom: boolean }

export const viewOf = (id: PromptFile): PromptView => ({ id, path: fileOf(id), body: bodyOf(id), default: defaultOf(id), custom: existsSync(fileOf(id)) })

export function savePrompt(id: PromptFile, body: string): PromptView {
  if (body === defaultOf(id)) return resetPrompt(id)
  mkdirSync(dirname(fileOf(id)), { recursive: true })
  writeAtomic(fileOf(id), body)
  return viewOf(id)
}

export function resetPrompt(id: PromptFile): PromptView {
  rmSync(fileOf(id), { force: true })
  return viewOf(id)
}

export function instructions(id: PromptFile): string {
  const body = bodyOf(id)
  return body.replace(/<!--[\s\S]*?-->/g, '').trim()
}

export const HUB = 'From the hub:'

export function withTyped(head: string, label: string, typed: string): string {
  const own = typed.replace(/\r\n?/g, '\n').trim()
  if (!own) return head
  return head ? `${head}\n\n${label}\n${own}` : own
}

export function typedPart(s: unknown): string {
  const text = String(s ?? '')
  if (!text.startsWith(HUB)) return text
  const at = text.indexOf('\n\n')
  return at < 0 ? '' : text.slice(at + 2).replace(/^[^\n]*:\n/, '')
}

const LABEL: Record<PromptId, string> = { task: 'My prompt:', 'todo-handoff': 'My todo:', ticket: 'My ticket:', review: 'My review:', test: 'My test:' }

export function compose(id: PromptId, typed: string, hub: readonly (string | false | undefined)[] = []): string {
  const head = [...hub, instructions(id)]
    .map(s => oneLine(s || '').trim())
    .filter(Boolean)
    .join(' ')
  return withTyped(head && `${HUB} ${head}`, LABEL[id], typed)
}
