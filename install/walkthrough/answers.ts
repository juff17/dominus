// What the install walkthrough keeps of its own: whether it has asked yet,
// and the answers that aren't hub Settings (those go to settings.ts, where
// the hub's Settings screen can change them later). Kept out of the repo, in
// $XDG_CONFIG_HOME/dominus/install.json.

import { homedir } from 'node:os'
import { join } from 'node:path'

import { isRecord, readJsonFile, writeAtomic } from '../../backend/core/json.ts'

export type Answers = {
  // The pages have been through once; later runs skip them unless
  // --reconfigure, or a question added since has no answer yet.
  asked: boolean
  // The desktop app; null before anyone answered.
  desktop: boolean | null
  // The KDE tray widget; null before anyone answered.
  widget: boolean | null
}

export const answersFile = (): string =>
  process.env.DOMINUS_ANSWERS || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'dominus', 'install.json')

// A missing or broken file is no answers yet.
export function loadAnswers(file = answersFile()): Answers {
  const saved = readJsonFile(file)
  if (!isRecord(saved)) return { asked: false, desktop: null, widget: null }
  const yesNo = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
  return { asked: saved.asked === true, desktop: yesNo(saved.desktop), widget: yesNo(saved.widget) }
}

// Written whole through a rename, so a reader never sees half of it.
export function saveAnswers(answers: Answers, file = answersFile()): void {
  writeAtomic(file, `${JSON.stringify({ version: 1, ...answers }, null, 2)}\n`)
}
