import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function asAgent(w, d, jobId, status = 'idle') {
  const listed = async () => (await d.get('/v1/agents')).body.agents.find(a => a.jobId === jobId)
  const until = async what => {
    for (let i = 0; i < 200; i++) {
      const v = await what()
      if (v) return v
      await sleep(60)
    }
    throw new Error(`no agent for ${jobId}`)
  }
  const agent = await until(listed)
  const file = join(w.box.claude, 'sessions', `${agent.id}.json`)
  const saved = () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }
  await until(saved)
  const proc = spawn('sleep', ['86400'], { stdio: 'ignore' })
  proc.unref()
  const set = s => writeFileSync(file, JSON.stringify({ ...saved(), pid: proc.pid, status: s, statusUpdatedAt: Date.now() }))
  set(status)
  await until(async () => (await listed())?.pid === proc.pid)
  const token = readFileSync(join(w.env.XDG_RUNTIME_DIR, 'agent-hub', 'mcp.token'), 'utf8').trim()
  return { agent, proc, set, headers: { authorization: `Bearer ${token}`, 'dominus-caller': String(proc.pid) } }
}
