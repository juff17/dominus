import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const slug = p => p.replace(/[^a-zA-Z0-9]/g, '-')
let clock = Date.now() - 600_000
const at = () => new Date((clock += 1000)).toISOString()

export const said = content => ({ type: 'user', timestamp: at(), message: { role: 'user', content } })
export const reply = text => ({ type: 'assistant', timestamp: at(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
export const uses = (id, name, input) => ({ type: 'assistant', timestamp: at(), message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } })
export const got = (id, content, toolUseResult = {}) => ({ ...said([{ type: 'tool_result', tool_use_id: id, content }]), toolUseResult })

export const transcriptIn = (w, id, folder) => join(w.box.claude, 'projects', slug(join(w.root, 'projects', folder)), `${id}.jsonl`)
export const linesOf = entries => entries.map(e => `${JSON.stringify(e)}\n`).join('')

export function chatIn(w, { id, job, folder, entries, status = 'idle', startedAt = 0, ...screen }) {
  const session = join(w.box.claude, 'sessions', `${id}.json`)
  const transcript = transcriptIn(w, id, folder)
  writeFileSync(`${transcript}.new`, linesOf(entries))
  renameSync(`${transcript}.new`, transcript)
  writeFileSync(join(w.root, `chat-${job}.json`), JSON.stringify({ session, transcript, ...screen }))
  const since = Date.now()
  writeFileSync(session, JSON.stringify({ ...JSON.parse(readFileSync(session, 'utf8')), status, statusUpdatedAt: since, ...(startedAt ? { startedAt } : {}) }))
  return since
}

export function subagentIn(w, { id, folder, agent, call, name, type = 'Explore', entries, isFinished = false }) {
  const dir = join(w.box.claude, 'projects', slug(join(w.root, 'projects', folder)), id, 'subagents')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${agent}.jsonl`), entries.map(e => `${JSON.stringify({ ...e, isSidechain: true })}\n`).join(''))
  writeFileSync(join(dir, `${agent}.meta.json`), JSON.stringify({ agentType: type, description: name, toolUseId: call, spawnDepth: 1, ...(isFinished ? { finished: true } : {}) }))
}

export const plans = (...subjects) => subjects.flatMap((subject, i) => [uses(`plan${i}`, 'TaskCreate', { subject }), got(`plan${i}`, 'Created', { task: { id: String(i + 1), subject } })])
export const task = (n, status) => [uses(`task${n}-${status}`, 'TaskUpdate', { taskId: String(n), status }), got(`task${n}-${status}`, 'Updated', { success: true })]

export const CHOICES = ['Yes', 'Yes, and don’t ask again for: npm test *', 'No']
const pick = (label, description) => ({ label, description })
export const QUESTIONS = [
  { question: 'How should the retry wait?', header: 'Retry', multiSelect: false, options: [pick('Wait for the event (Recommended)', 'The test follows the retry itself, so it never guesses a time'), pick('Fake the clock', 'Faster, but the test no longer runs the real timer'), pick('Wait longer', 'A one-line change that still can fail on a slow machine')] },
  { question: 'Which tests should run it?', header: 'Tests', multiSelect: true, options: [pick('Checkout', 'The flaky one'), pick('Login', 'It waits the same way')] },
]

export const parserTalk = [
  said('The parser drops the last line when a file has no newline at the end. Find out why and fix it.'),
  uses('p1', 'Read', { file_path: 'src/parse.js' }),
  got('p1', '1 export', { file: { numLines: 96 } }),
  uses('p2', 'Bash', { command: 'git log -3 --oneline', description: 'Show the last commits' }),
  got('p2', 'a1b2c3d Split the parser\nd4e5f6a Start'),
  reply('The loop in `src/parse.js` only pushes a line when it meets `\\n`, so the text after the last one is never kept.\n\nI’ll push what is left after the loop, and add a test with no newline at the end.'),
  uses('p3', 'Edit', { file_path: 'src/parse.js' }),
  got('p3', 'Updated', { structuredPatch: [{ lines: [' for (const c of text) {', '-  push(line)', '+  if (line) push(line)', '+  done = true', ' }'] }] }),
  uses('p4', 'Bash', { command: 'npm test -- parse', description: 'Run the parser tests' }),
  got('p4', '✓ keeps the last line without a newline\n12 passed (0.8s)'),
]
