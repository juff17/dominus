import { existsSync, realpathSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeAtomic } from '../../core/json.ts'
import { type Logger, errCode } from '../../core/log.ts'
import { bin, installRoot } from '../../core/paths.ts'

export const loginEntry = (env: NodeJS.ProcessEnv = process.env): string => join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'autostart', 'dominusd.desktop')
const installedDominusd = (env: NodeJS.ProcessEnv = process.env): string => join(installRoot(env), 'backend', 'bin', 'dominusd')

const quoted = (path: string): string => `"${path.replace(/["`$\\]/g, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%')}"`

export const entryText = (exec: string): string =>
  ['[Desktop Entry]', 'Type=Application', 'Name=Dominus background service', 'Comment=Restarts your agents when you log in', `Exec=${quoted(exec)}`, 'Icon=dominus', 'Terminal=false', 'NoDisplay=true', ''].join('\n')

function isInstalled(installed: string, mine: string): boolean {
  try {
    return realpathSync(installed) === realpathSync(mine)
  } catch (err) {
    if (errCode(err) === 'ENOENT') return false
    throw err
  }
}

export function startAtLogin(isOn: boolean, log: Pick<Logger, 'info' | 'warn'>, { entry = loginEntry(), installed = installedDominusd(), mine = bin('dominusd') } = {}): void {
  try {
    if (!isInstalled(installed, mine)) return
    const isThere = existsSync(entry)
    if (isOn && !isThere) {
      writeAtomic(entry, entryText(installed))
      log.info('login start added', { path: entry })
    } else if (!isOn && isThere) {
      rmSync(entry)
      log.info('login start removed', { path: entry })
    }
  } catch (err) {
    log.warn('login start not changed', { path: entry, err })
  }
}
