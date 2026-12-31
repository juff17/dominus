import { ForgeApp, Gate, REST, type Rule, find, live, personOf } from '../../../settings/automations.ts'
import { settings } from '../../../agents/watching/shared.ts'

const PUSHED: Record<string, string> = {
  ask: 'its push waits for approval',
  agent: 'approve its push yourself once it is right',
  auto: 'its push goes out without asking',
}
const REBASE: Record<string, string> = {
  off: "clean rebase off: don't rebase a branch that is only behind",
  on: 'clean rebase on: rebase whenever the branch is behind its base',
}
const CONFLICT: Record<string, string> = {
  off: 'conflicted rebase off: on a conflict abort the rebase and leave it to the user',
  on: 'conflicted rebase on: resolve conflicts',
}
const rebaseLine = (words: Record<string, string>, v: string): string => (v === 'off' ? words.off : `${words.on} (${PUSHED[v] ?? PUSHED.ask})`)
const CI: Record<string, string> = {
  off: "ci fixes off: report a failure the code caused, don't fix it",
  on: 'ci fixes on: fix a failure the code caused',
}
const ANSWER: Record<string, string> = {
  ask: 'propose the reply for approval',
  agent: "propose the reply, then approve it yourself once it's right",
  auto: 'propose the reply, it posts without asking',
}
const COMMENT: Record<string, string> = {
  fix: 'address without asking',
  askFirst: 'ask before fixing',
  reply: 'reply only, no fix',
  ignore: 'ignore, no fix and no reply',
}

function firstMatch(what: string, rules: readonly Rule[], said: (r: Rule) => string): string {
  const others = rules.length > 1 ? 'anyone else' : 'anyone'
  return `${what}, first match wins: ${rules.map((r, i) => `${i + 1}. ${r.which === REST ? others : personOf(r.which)}: ${said(r)}`).join('; ')}`
}

const onOff = (what: string, r: Rule | undefined): string => (r ? '' : `${what} off: don't propose one`)

export function babysitSettings(app: ForgeApp): string {
  const { automations: rules, 'monitors.pipelines.runManual': mayRunManual } = settings()
  const gate = (event: string, which: string): string => find(rules, app, event, which)?.gate ?? 'off'
  return [
    firstMatch('comment rules', live(rules, app, 'comment'), r => COMMENT[r.act]),
    firstMatch('reply rules', live(rules, app, 'answer'), r => (r.act === 'leave' ? 'never propose a reply, keep it for the briefing' : ANSWER[r.gate ?? Gate.Ask])),
    rebaseLine(REBASE, gate('behind', 'clean')),
    rebaseLine(CONFLICT, gate('behind', 'conflict')),
    rebaseLine(CI, gate('fails', 'monitored')),
    onOff('retries', find(rules, app, 'flaky', 'pr')),
    onOff('moves', find(rules, app, 'pushed', 'local')),
    mayRunManual ? (app === ForgeApp.Gitlab ? onOff('manual jobs', find(rules, app, 'manual', 'pr')) : '') : "manual jobs off: don't propose one, nor a deployment",
  ]
    .filter(Boolean)
    .join(', ')
}
