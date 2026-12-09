import { homedir } from 'node:os'
import { join } from 'node:path'

import { isRecord, readJsonFile, writeAtomic } from '../../backend/core/json.ts'

export type Answers = {
  asked: boolean
  desktop: boolean | null
  widget: boolean | null
}

export const answersFile = (): string =>
  process.env.DOMINUS_ANSWERS || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dominus', 'install.json')

export function loadAnswers(file = answersFile()): Answers {
  const saved = readJsonFile(file)
  if (!isRecord(saved)) return { asked: false, desktop: null, widget: null }
  const yesNo = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
  return { asked: saved.asked === true, desktop: yesNo(saved.desktop), widget: yesNo(saved.widget) }
}

export function saveAnswers(answers: Answers, file = answersFile()): void {
  writeAtomic(file, `${JSON.stringify({ version: 1, ...answers }, null, 2)}\n`)
}
