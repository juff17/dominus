import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { readTextFile, writeAtomic } from '../core/json.ts'
import { logger } from '../core/log.ts'
import { DOMINUS, FLAG_CRITERIA, GENERAL } from '../core/prompts/shared.ts'

const log = logger('settings')

export const promptsDir = (): string =>
  process.env.AGENT_HUB_PROMPTS || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dominus', 'prompts')

export const PromptId = { Task: 'task', TodoHandoff: 'todo-handoff', Ticket: 'ticket', Review: 'review', Logs: 'logs' } as const
export type PromptId = (typeof PromptId)[keyof typeof PromptId]
export const AGENTS: readonly PromptId[] = Object.values(PromptId)

export const PromptFile = { General: 'general', Flags: 'flags', ...PromptId } as const
export type PromptFile = (typeof PromptFile)[keyof typeof PromptFile]
export const PROMPTS: readonly PromptFile[] = Object.values(PromptFile)

export const fileOf = (id: PromptFile): string => join(promptsDir(), `${id}.md`)

export const defaultOf = (id: PromptFile): string => (id === PromptFile.General ? GENERAL : id === PromptFile.Flags ? FLAG_CRITERIA : '')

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

const HUB = 'From the hub:'

export const typedText = (typed: string): string => typed.replace(/\r\n?/g, '\n').trim()

export function withTyped(head: string, label: string, typed: string): string {
  const own = typedText(typed)
  return own ? `${head}\n\n${label}\n${own}` : head
}

export function typedPart(s: unknown): string {
  const text = typeof s === 'string' ? s : ''
  if (!text.startsWith(HUB)) return text
  const at = text.indexOf('\n\n')
  return at < 0 ? '' : text.slice(at + 2).replace(/^[^\n]*:\n/, '')
}

export const systemPrompt = (rules: readonly (string | false | undefined)[]): string => [DOMINUS, ...rules].filter(Boolean).join('\n\n')
