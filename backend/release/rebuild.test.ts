import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'rebuild-'))
after(() => rmSync(root, { recursive: true, force: true }))
process.env.AGENT_HUB_LOG_DIR = join(root, 'logs')
const { rebuildApp } = await import('./rebuild.ts')
const logged = () => readFileSync(join(root, 'logs', 'dominus.log'), 'utf8')

function checkout(name: string, build: string) {
  const dir = join(root, name)
  mkdirSync(join(dir, 'desktop', 'node_modules'), { recursive: true })
  writeFileSync(join(dir, 'desktop', 'build.mjs'), build)
  return dir
}

test('a rebuild over its limit is ended with everything it started, though a program of its own holds the output', { timeout: 20_000 }, async () => {
  const pidFile = join(root, 'grandchild.pid')
  const dir = checkout('stuck', `import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: 'inherit' })
writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))
setInterval(() => {}, 1000)
`)
  const said: string[] = []
  assert.equal(await rebuildApp(dir, line => void said.push(line), 1500), false)
  const pid = readFileSync(pidFile, 'utf8')
  for (const end = Date.now() + 5000; existsSync(`/proc/${pid}`) && !/^State:\tZ/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); ) {
    assert.ok(Date.now() < end, 'what the rebuild started still runs')
    // ast-grep-ignore: await-in-loop
    await new Promise(setImmediate)
  }
  assert.match(said.join('\n'), /so it was stopped/)
})

test('a program a good rebuild leaves behind doesn’t hold the restart up', { timeout: 20_000 }, async () => {
  const dir = checkout('left', `import { spawn } from 'node:child_process'
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit', detached: true }).unref()
`)
  const started = performance.now()
  assert.equal(await rebuildApp(dir, () => {}), true)
  assert.ok(performance.now() - started < 10_000)
})

test('a rebuild that is skipped is in the log, since the app shows no output', async () => {
  const dir = join(root, 'bare')
  mkdirSync(join(dir, 'desktop'), { recursive: true })
  assert.equal(await rebuildApp(dir, () => {}), false)
  assert.match(logged(), /ERROR dominus: desktop not rebuilt \{.*bare\/desktop\/node_modules.*"node_modules is missing"/)
})
