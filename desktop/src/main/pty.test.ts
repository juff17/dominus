import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { open, resize, write } from './pty.ts'

test('a terminal starts at the size asked for, over its own resize pipe', async () => {
  let text = ''
  const code = await new Promise<number | null>(done => {
    open(1, 'a', ['sh', '-c', 'stty size'], '', 91, 37, { data: (_, s) => (text += s), exit: (_, c) => done(c) })
  })
  assert.equal(code, 0, text)
  assert.match(text, /37 91/)
})

test('the bridge ignores the user’s PYTHONPATH, and its program never holds the resize pipe', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pty-path-'))
  const was = process.env.PYTHONPATH
  t.after(() => {
    if (was === undefined) delete process.env.PYTHONPATH
    else process.env.PYTHONPATH = was
    rmSync(dir, { recursive: true, force: true })
  })
  writeFileSync(join(dir, 'pty.py'), 'raise SystemExit("the user’s module was imported")\n')
  process.env.PYTHONPATH = dir
  let text = ''
  const code = await new Promise<number | null>(done => {
    open(1, 'b', ['sh', '-c', '[ -e /proc/$$/fd/3 ] && echo held || echo free'], '', 80, 24, { data: (_, s) => (text += s), exit: (_, c) => done(c) })
  })
  assert.equal(code, 0, text)
  assert.match(text, /free/)
})

test('typing into or resizing a terminal that just died does not end the app, so every pipe it writes to handles its errors', async () => {
  const isGone = (pid: number) => !existsSync(`/proc/${pid}/stat`) || /\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'))
  let text = ''
  await new Promise<void>(done => {
    open(1, 'c', ['sh', '-c', 'echo "bridge $PPID."; exec cat'], '', 80, 24, {
      data: (_, s) => {
        text += s
        const pid = Number(/bridge (\d+)\./.exec(text)?.[1])
        if (!pid || isGone(pid)) return
        process.kill(pid, 'SIGKILL')
        for (const end = Date.now() + 5000; !isGone(pid) && Date.now() < end; );
        write(1, 'c', 'late')
        resize(1, 'c', 90, 30)
      },
      exit: () => done(),
    })
  })
  assert.match(text, /bridge \d+\./)
})
