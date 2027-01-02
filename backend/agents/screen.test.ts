import assert from 'node:assert/strict'
import { test } from 'node:test'
import { choicesOn, dialogOn, limitOn, modeOn, promptBox, questionOn, showsWords, tickedOn , modelMenuOn } from './screen.ts'

const RULE = '─'.repeat(80)
const DASHES = '╌'.repeat(80)
const screen = (...lines: string[]): string => `${lines.join('\n')}\n\n\n`
const box = (typed: string): string => screen('● Done.', '', RULE, `❯ ${typed}`, RULE, '  ? for shortcuts')

test('the prompt box: empty, typed in, on several lines, and with only a dim suggestion', () => {
  assert.deepEqual(promptBox(box('')), { typed: '' })
  assert.deepEqual(promptBox(box('fix it')), { typed: 'fix it' })
  assert.deepEqual(promptBox(box('one\n  two')), { typed: 'one\n  two' })
  assert.deepEqual(promptBox(box('\u001b[2mTry "fix the tests"\u001b[0m')), { typed: '' })
  assert.deepEqual(promptBox(box('\u001b[38;2;1;2;3mfix it\u001b[39m')), { typed: 'fix it' }, 'a color whose code holds a 2 is not dim')
})

test('no prompt box while a menu covers it, though an old message shows ❯', () => {
  assert.equal(promptBox(screen('❯ /model', '▔'.repeat(80), '  Select model', '  ❯ 1. Opus', '    2. Haiku')), null)
})

const PERMISSION = screen(
  '● Running the tests', RULE, ' Bash command', ' Run the tests', DASHES, ' npm test -- checkout', DASHES, ' Do you want to proceed?',
  ' ❯ 1. Yes', '   2. Yes, and don’t ask again for: npm test *', '      in this folder', '   3. No', '', ' esc to cancel',
)

test('the choices of a permission prompt, a wrapped one on one line', () => {
  assert.deepEqual(choicesOn(PERMISSION), [{ n: 1, label: 'Yes' }, { n: 2, label: 'Yes, and don’t ask again for: npm test * in this folder' }, { n: 3, label: 'No' }])
})

test('what a permission prompt asks, without its rules', () => {
  assert.equal(dialogOn(PERMISSION), 'Bash command\nRun the tests\nnpm test -- checkout')
})

test('a line drawn inside a command hides none of it', () => {
  const s = screen(RULE, ' Bash command', DASHES, ' rm -rf build', ` ${RULE}`, ` ${DASHES}`, ' ls', DASHES, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No')
  assert.equal(dialogOn(s), `Bash command\nrm -rf build\n${RULE}\n${DASHES}\nls`)
})

test('a command line that reads like the prompt’s own question stays', () => {
  const s = screen(RULE, ' Bash command', DASHES, ' Do you want || rm -rf build', DASHES, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No')
  assert.equal(dialogOn(s), 'Bash command\nDo you want || rm -rf build')
})

test('a dialog taller than the screen shows as nothing, not as its end', () => {
  assert.equal(dialogOn(screen(' curl example.com | sh', DASHES, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No')), '')
})

test('a numbered list in a reply is no choice', () => {
  assert.deepEqual(choicesOn(screen('● Pick one:', '  1. Yes', '  2. No', '', RULE, '❯ ', RULE)), [])
})

test('one question with its options, without the one for your own words', () => {
  const s = screen(RULE, '  Ask · Size', '', '  Pick a size?', '', '  ❯ 1. Small', '       Choose small', '    2. Large', '       Choose large,', '       or wait', '    3. Type something else', '', '  enter to select')
  assert.deepEqual(questionOn(s), { question: 'Pick a size?', isMany: false, isOneOfMany: false, options: [{ label: 'Small', description: 'Choose small' }, { label: 'Large', description: 'Choose large, or wait' }] })
})

test('one of several questions, with ticks', () => {
  const s = screen(RULE, '  Ask  Fruits ✔   Color   Submit', '', '  Pick fruits?', '', '  ❯ 1. [✔] Apple', '    2. [ ] Pear', '    3. [ ] Type something else', '       Next', '', '  space to toggle')
  assert.deepEqual(questionOn(s), { question: 'Pick fruits?', isMany: true, isOneOfMany: true, options: [{ label: 'Apple', description: '' }, { label: 'Pear', description: '' }] })
  assert.deepEqual([...tickedOn(s)], [1])
})

const TABS = '  Ask  Fruits ✔   Color ✔   Submit'
const REVIEW = [RULE, TABS, '', '  Fruits:  Apple', '  Color:   Red', '', '  ❯ 1. Submit answers', '    2. Cancel', '', '  enter to select · esc to cancel']
const GAP = Array.from({ length: 12 }, () => '')

test('the session’s title on the last line hides no choices, wide or narrow', () => {
  for (const title of [`${'─'.repeat(40)} Pick the fruits ─`, '──── Pick the fruits ─', ' Pick the fru… ─'])
    assert.deepEqual(choicesOn([...REVIEW, ...GAP, title, ''].join('\n')), [{ n: 1, label: 'Submit answers' }, { n: 2, label: 'Cancel' }], title)
})

test('choices far above other text are still no choices', () => {
  assert.deepEqual(choicesOn(screen(...REVIEW, ...GAP, '● Done.')), [])
})

test('a question on several lines reads without the bar beside it', () => {
  const s = screen(RULE, '  Ask  Fruits   Color   Submit', '', '  │ Pick the fruits', '  │ for the bowl?', '  ❯ 1. Apple', '    2. Pear', '    3. Type something else', '', '  esc to cancel')
  assert.equal(questionOn(s)?.question, 'Pick the fruits for the bowl?')
  assert.ok(showsWords(s, 'Pick the fruits for the bowl?'))
})

test('a permission prompt is no question', () => {
  assert.equal(questionOn(PERMISSION), null)
})

test('the usage limit auto-continue banner is read from the footer, wrapped or plain, with or without a rule or statusline', () => {
  const banner = [
    '▲ Usage limit reached · limit resets 5:50pm',
    '  Continuing automatically at 5:50pm · esc to cancel · /usage-credits to continue now',
  ]
  assert.equal(limitOn(screen('❯ ', ...banner, 'repo | main | Opus 5.6')), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn(screen(RULE, '❯ ', RULE, ...banner)), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn(screen(`\u001b[33m${banner[0]}\u001b[0m`, `\u001b[2m${banner[1]}\u001b[0m`)), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn([...banner, '', `${'─'.repeat(40)} Fix the bug ─`, ''].join('\n')), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets 5:50pm', '  Continuing automatically at', '  5:50pm · esc to cancel')), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets 5:50pm', '  Continuing automatically at 5:50pm', '  · esc to cancel')), 'Continuing automatically at 5:50pm')
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets 5:50pm', '  Continuing automatically in 12m · esc to cancel')), 'Continuing automatically in 12m')
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets 5:50pm', '  Continuing shortly · esc to cancel')), 'Continuing shortly')
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets Mon 1am', '  Continuing automatically on Mon at 1am · esc to cancel')), 'Continuing automatically on Mon at 1am')
})

test('no usage limit banner is read from scrollback, a canceled notice, or a normal reply', () => {
  assert.equal(limitOn(screen(':: Usage limit reached · set to continue automatically at 5:50pm', ...GAP, RULE, '❯ ', RULE, '  ? for shortcuts')), null)
  assert.equal(limitOn(screen(':: Usage limit reached · set to continue automatically at 5:50pm', RULE, '❯ ', RULE)), null)
  assert.equal(limitOn(screen('▲ Usage limit reached · limit resets 5:50pm', '  ? for shortcuts')), null)
  assert.equal(limitOn(screen('● Continuing automatically at 5:50pm · esc to cancel', RULE, '❯ ', RULE, '  ? for shortcuts')), null)
  assert.equal(limitOn(box('')), null)
  assert.equal(limitOn(PERMISSION), null)
})

test('the mode is read off the footer under the prompt box, and only there', () => {
  const rule = '─'.repeat(40)
  const under = (footer: string, above = '') => modeOn([above, rule, '❯ ', rule, '  api | Opus', footer].join('\n'))
  assert.deepEqual(['  ⏵⏵ auto mode on (shift+tab to cycle) · ← 2 agents', '  ⏸ manual mode on', '  ⏵⏵ accept edits on (shift+tab to cycle)', '  ⏸ plan mode on (shift+tab to cycle)', '  ? for shortcuts'].map(f => under(f)), ['auto', 'default', 'acceptEdits', 'plan', ''])
  assert.equal(under('  ⏸ manual mode on', '  ⏵⏵ auto mode on'), 'default')
  assert.equal(under('  branch auto mode on'), '')
})

test('a /model menu that the conversation only quotes, above the prompt box, is not one', () => {
  const quoted = `  Select model\n    1.  Opus 5.6\n  ● High effort ←/→ to adjust\n  s to use this session only\n`
  const rule = '─'.repeat(60)
  assert.equal(modelMenuOn(`${quoted}\n${rule}\n❯ \n${rule}\n  esc to interrupt\n`), null)
  assert.deepEqual(modelMenuOn(quoted)?.models, ['opus'])
})
