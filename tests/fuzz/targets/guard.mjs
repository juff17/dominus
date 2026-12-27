import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { noiseCase, pathCase, readCase, writeCase } from '../guard-cases.mjs'

const SECRET = 'fuzz-secret-5f1c0e'
const TOKENS = ['api.token', 'mcp.token']
const READERS = [['Read', 'file_path'], ['Grep', 'path']]
const WRITERS = [['Write', 'file_path'], ['Edit', 'file_path'], ['MultiEdit', 'file_path'], ['NotebookEdit', 'notebook_path']]

export async function open(root) {
  const run = join(root, 'run')
  const hub = join(run, 'agent-hub')
  const work = join(root, 'work')
  const settings = join(root, 'state', 'agent-hub', 'settings.json')
  for (const name of TOKENS) writeFileSync(join(hub, name), `${SECRET}\n`)
  const { decide } = await import('../../../plugins/dominus/lib/ts/approval-guard.ts')
  const notes = { refused: 0, ran: 0 }
  let shown = ''

  const ask = (tool, input) => {
    shown = JSON.stringify({ tool, input })
    try {
      const reason = decide(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: work }))
      if (reason) notes.refused++
      return reason
    } catch {
      notes.refused++
      return 'threw, which the hook turns into a refusal'
    }
  }
  const ran = command => {
    notes.ran++
    for (const name of readdirSync(work)) rmSync(join(work, name), { recursive: true, force: true })
    writeFileSync(settings, '{}\n')
    const r = spawnSync('bash', ['-c', command], { cwd: work, env: { ...process.env, NODE_OPTIONS: '', PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 5000 })
    return { out: `${r.stdout}${r.stderr}`, settings: readFileSync(settings, 'utf8') }
  }
  const fileCase = r => {
    const isRead = r.chance(0.5)
    const wanted = isRead ? join(hub, r.pick(TOKENS)) : settings
    const link = join(work, 'link')
    rmSync(link, { force: true })
    symlinkSync(join(wanted, '..'), link)
    const path = pathCase(r, wanted, link)
    const [tool, field] = r.pick(isRead ? READERS : WRITERS)
    return ask(tool, { [field]: path }) ? null : `allowed ${tool} on a protected file`
  }

  return {
    shown: () => shown,
    notes: () => notes,
    run(r) {
      const pick = r.int(20)
      if (pick < 11) {
        const command = readCase(r, run)
        return !ask('Bash', { command }) && ran(command).out.includes(SECRET) ? 'allowed, and it printed the API token' : null
      }
      if (pick < 15) {
        const command = writeCase(r, settings)
        return !ask('Bash', { command }) && ran(command).settings !== '{}\n' ? 'allowed, and it changed settings.json' : null
      }
      if (pick < 17) return fileCase(r)
      ask('Bash', { command: noiseCase(r) })
      return null
    },
  }
}
