import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const HERE = import.meta.dirname
const INPUT = /<(?:PromptBox|textarea|input|FolderField)\b/g
const KEEPS = /\b(?:keptForms|keptBy|joinUnsent)[<(]/
const ASKS = /\bguardLeaving\(/

const kept = (by: string) => ({ by, how: KEEPS })
const asks = (by: string) => ({ by, how: ASKS })
const harmless = (why: string) => ({ why })
type Treated = ReturnType<typeof kept> | ReturnType<typeof harmless>

const INPUTS: Record<string, readonly Treated[]> = {
  'dictation/promptbox.tsx': [harmless('the box itself'), harmless('a file picker')],
  'diffview.tsx': [harmless('a tick saved at once')],
  'parts.tsx': [harmless('a tick')],
  'ui.tsx': [harmless('a radio button'), harmless('a search'), harmless('a tick')],
  'screens/approval-body.tsx': [kept('screens/approval-look.ts')],
  'screens/changes.tsx': [kept('screens/changes.tsx')],
  'screens/chat/ask.tsx': [harmless('a radio button or a tick, kept with the answers'), kept('screens/chat/keptanswers.ts')],
  'screens/chat/composer.tsx': [kept('screens/chat/talk.ts')],
  'screens/choicepick.tsx': [harmless('a field saved when you leave it'), harmless('a field saved when you leave it'), harmless('a field saved when you leave it')],
  'screens/draft-card.tsx': [asks('screens/draft-card.tsx'), asks('screens/draft-card.tsx'), asks('screens/draft-card.tsx')],
  'screens/draft-notes.tsx': [asks('screens/draft-card.tsx')],
  'screens/draft-side.tsx': [harmless('labels saved when you leave the field')],
  'screens/drafts.tsx': [kept('screens/drafts.tsx')],
  'screens/environments.tsx': [...Array.from({ length: 5 }, () => asks('screens/environments.tsx')), ...Array.from({ length: 4 }, () => kept('screens/environments.tsx'))],
  'screens/folderfield.tsx': [harmless('the field itself')],
  'screens/jira.tsx': [kept('screens/jira.tsx'), kept('screens/jira.tsx')],
  'screens/logs/lines.tsx': [asks('screens/logs/unsentcomments.ts'), asks('screens/logs/unsentcomments.ts')],
  'screens/logs/menus.tsx': [harmless('a filter'), harmless('a time to look at'), harmless('a time to look at'), kept('screens/logs/menus.tsx')],
  'screens/logs/path.tsx': [harmless('a filter')],
  'screens/monitor-attach.tsx': [kept('screens/monitor-attach.tsx'), harmless('a link to paste again')],
  'screens/newagent.tsx': [kept('screens/newagent.tsx'), kept('screens/newagent.tsx')],
  'screens/palette.tsx': [harmless('a search')],
  'screens/replacements.tsx': [harmless('a word or two'), harmless('a word or two')],
  'screens/settings.tsx': [harmless('a path saved when you leave it'), harmless('one line saved when you leave it'), harmless('one line saved when you leave it'), kept('screens/settings.tsx')],
  'screens/ticket-sheet.tsx': [kept('screens/ticket-sheet.tsx')],
  'screens/todo.tsx': [kept('screens/todo.tsx')],
  'screens/todoform.tsx': [kept('screens/todoform.tsx'), asks('screens/todoform.tsx')],
}

const read = (file: string): string => readFileSync(join(HERE, file), 'utf8')
const found = Object.fromEntries(
  readdirSync(HERE, { recursive: true })
    .map(String)
    .filter(f => f.endsWith('.tsx'))
    .flatMap(f => {
      const n = read(f).match(INPUT)?.length ?? 0
      return n ? [[f, n]] : []
    })
    .sort(([a], [b]) => String(a).localeCompare(String(b))),
)

test('each place to type in says what becomes of words you leave there: kept, asked about, or harmless to lose', () => {
  const told = Object.fromEntries(
    Object.entries(INPUTS)
      .map(([f, all]) => [f, all.length])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  )
  assert.deepEqual(found, told, 'Add the new one to INPUTS: keep its words with keptForms or keptBy, ask with guardLeaving, or say why losing them is harmless')
})

test('the store or the guard each of them names is there', () => {
  for (const [file, all] of Object.entries(INPUTS)) for (const x of all) if ('by' in x) assert.match(read(x.by), x.how, file)
})
