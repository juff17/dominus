import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { entryText, loginEntry, startAtLogin } from './login-start.ts'

const root = mkdtempSync(join(tmpdir(), 'login-start-'))
after(() => rmSync(root, { recursive: true, force: true }))
const log = { info: () => {}, warn: (_: string, f: unknown) => assert.fail(JSON.stringify(f)) }
const mine = join(root, 'dominusd')
const installed = join(root, 'installed')
writeFileSync(mine, '')
symlinkSync(mine, installed)

test('the login entry comes and goes with the setting, and one the user changed is kept', () => {
  const entry = loginEntry({ XDG_CONFIG_HOME: join(root, 'config') })
  startAtLogin(true, log, { entry, installed, mine })
  assert.equal(readFileSync(entry, 'utf8'), `[Desktop Entry]\nType=Application\nName=Dominus background service\nComment=Restarts your agents when you log in\nExec="${installed}"\nIcon=dominus\nTerminal=false\nNoDisplay=true\n`)
  writeFileSync(entry, 'Hidden=true\n')
  startAtLogin(true, log, { entry, installed, mine })
  assert.equal(readFileSync(entry, 'utf8'), 'Hidden=true\n')
  startAtLogin(false, log, { entry, installed, mine })
  assert.equal(existsSync(entry), false)
  startAtLogin(false, log, { entry, installed, mine })
})

test('a dominusd that isn’t the installed one, as in a worktree or a test, changes nothing', () => {
  const entry = join(root, 'other', 'dominusd.desktop')
  const other = join(root, 'other-dominusd')
  writeFileSync(other, '')
  startAtLogin(true, log, { entry, installed, mine: other })
  startAtLogin(true, log, { entry, installed: join(root, 'missing'), mine })
  assert.equal(existsSync(entry), false)
})

test('Exec is quoted as the desktop entry format asks', () => {
  assert.match(entryText('/home/a b/100%/x$y/dominusd'), /^Exec="\/home\/a b\/100%%\/x\\\\\$y\/dominusd"$/m)
})
