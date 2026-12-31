import { CLI, type ForgeId } from '../../core/forge.ts'
import { logger } from '../../core/log.ts'
import { run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { LoginState, type LoginTarget, type LoginView, type Logins, logins } from './logins.ts'
import { Cli } from '../../settings/scopes.ts'
import { load as settings } from '../../settings/settings.ts'
import type { Context } from '../../server/context.ts'
import { invalid } from '../../server/http.ts'
import { serving } from '../../server/serve.ts'
import { SETTINGS_API } from './api.ts'
import { type Part, resource } from '../../server/module.ts'

const log = logger('logins')
const serve = serving(SETTINGS_API)

function loginTargets(): LoginTarget[] {
  const v = settings()
  return [
    ...(v['monitors.github'] ? v['monitors.githubHosts'].map(host => ({ cli: Cli.Gh, host })) : []),
    ...(v['monitors.gitlab'] ? v['monitors.gitlabHosts'].map(host => ({ cli: Cli.Glab, host })) : []),
  ]
}

export function openLogins(ctx: Context): Logins {
  return logins({ run, targets: loginTargets, log, changed: () => ctx.publish() })
}

function loginMessage(l: LoginView): { isOk: boolean; message: string } {
  const words = { cli: l.cli, host: l.host, account: l.account, err: l.err }
  if (l.state === LoginState.In) return { isOk: true, message: t(l.account ? 'desktop.api.loginIn' : 'desktop.api.loginInNoName', words) }
  if (l.state === LoginState.Missing) return { isOk: false, message: t('desktop.api.loginMissing', words) }
  if (l.state === LoginState.Failed) return { isOk: false, message: t('desktop.api.loginFailed', words) }
  return { isOk: false, message: t('desktop.api.loginOut', words) }
}

type ReadHost = { forge: ForgeId; host: string; ok: boolean; why?: string }

export function loginRoutes(ctx: Context, l: Logins, read: () => readonly ReadHost[] = () => []): Part {
  const resources = [
    resource('logins', l.version),
  ]
  const routes = [
    serve('GET /v1/logins', ({ answer }) => {
      for (const h of read()) if (!h.ok && h.why === 'auth') l.stale({ cli: CLI[h.forge], host: h.host })
      return answer(200, { logins: l.view() })
    }),

    serve('POST /v1/logins/check', ({ query: { cli = null, host = null }, isWaiting }) => {
      if ((cli === null) !== (host === null)) throw invalid(cli === null ? 'cli' : 'host', 'name both cli and host, or neither')
      const only = cli && host ? { cli, host } : undefined
      return ctx.act({ isWaiting }, 'check logins', { cli, host }, async () => {
        const checked = await l.check(only)
        if (only && checked[0]) return loginMessage(checked[0])
        const out = checked.filter(x => x.state !== LoginState.In).length
        return { isOk: out === 0, message: t('desktop.api.loginsChecked', { n: checked.length, out }) }
      })
    }),
  ]
  return { routes, resources }
}
