import { CLI, type ForgeId } from '../../core/forge.ts'
import { logger } from '../../core/log.ts'
import { run } from '../../core/proc.ts'
import { t } from '../../core/text.ts'
import { fileVersion } from '../../core/versions.ts'
import { LoginState, type LoginTarget, type LoginView, type Logins, logins } from './logins.ts'
import { Cli } from '../../settings/scopes.ts'
import { load as settings, settingsFile } from '../../settings/settings.ts'
import type { Context } from '../../server/context.ts'
import { invalid, ok, route } from '../../server/http.ts'
import { RouteScope } from '../../server/auth.ts'
import { type Part, resource } from '../../server/module.ts'

const log = logger('logins')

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

const CLIS: readonly Cli[] = [Cli.Gh, Cli.Glab]

type ReadHost = { forge: ForgeId; host: string; ok: boolean; why?: string }

export function loginRoutes(ctx: Context, l: Logins, read: () => readonly ReadHost[] = () => []): Part {
  const resources = [
    resource('/v1/logins', () => [l.version(), fileVersion(settingsFile())]),
  ]
  const routes = [
    route('GET', '/v1/logins', RouteScope.Read, () => {
      for (const h of read()) if (!h.ok && h.why === 'auth') l.stale({ cli: CLI[h.forge], host: h.host })
      return ok({ logins: l.view() })
    }),

    route('POST', '/v1/logins/check', RouteScope.Act, async req => {
      const cli = req.query.get('cli')
      const host = req.query.get('host')
      if ((cli === null) !== (host === null)) throw invalid(cli === null ? 'cli' : 'host', 'name both cli and host, or neither')
      if (cli !== null && !CLIS.includes(cli as Cli)) throw invalid('cli', 'cli is gh or glab')
      if (host !== null && !/^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) throw invalid('host', 'host is a hostname')
      const only = cli && host ? { cli: cli as Cli, host } : undefined
      return ctx.act(req, 'check logins', { cli, host }, async () => {
        const checked = await l.check(only)
        if (only && checked[0]) return loginMessage(checked[0])
        const out = checked.filter(x => x.state !== LoginState.In).length
        return { isOk: out === 0, message: t('desktop.api.loginsChecked', { n: checked.length, out }) }
      })
    }),
  ]
  return { routes, resources }
}
