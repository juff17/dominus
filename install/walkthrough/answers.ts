import { homedir } from 'node:os'
import { join } from 'node:path'

import { isRecord, readJsonFile, writeAtomic } from '../../backend/core/json.ts'
import { CoderId } from '../../backend/agents/coders/coder.ts'

export type Answers = {
  asked: boolean
  desktop: boolean | null
  coders: CoderId[]
}

const isCoder = (v: unknown): v is CoderId => v === CoderId.Claude || v === CoderId.Antigravity

export const answersFile = (): string =>
  process.env.DOMINUS_ANSWERS || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dominus', 'install.json')

export function loadAnswers(file = answersFile()): Answers {
  const saved = readJsonFile(file)
  if (!isRecord(saved)) return { asked: false, desktop: null, coders: [] }
  const yesNo = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
  const coders = Array.isArray(saved.coders) ? saved.coders.filter(isCoder) : []
  return { asked: saved.asked === true, desktop: yesNo(saved.desktop), coders }
}

export function saveAnswers(answers: Answers, file = answersFile()): void {
  writeAtomic(file, `${JSON.stringify({ version: 1, ...answers }, null, 2)}\n`)
}
