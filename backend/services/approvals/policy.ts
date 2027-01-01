import { isRecord, rec, str } from '../../core/json.ts'
import { App, ForgeApp, Gate, type Place, Policy, REST, type Rule, byPerson, byRepo, find, live, sameRepo } from '../../settings/automations.ts'

type Decision = { policy: Policy; rules: readonly Rule[]; isFixed: boolean; off: Place | null }

type Sent = { kind: string; pr?: unknown; [field: string]: unknown }

const STRICTER: readonly Gate[] = [Gate.Auto, Gate.Agent, Gate.Ask]
const strictest = (gates: readonly Gate[]): Gate => gates.reduce((a, b) => (STRICTER.indexOf(a) >= STRICTER.indexOf(b) ? a : b), 'auto')

const ASKS: Decision = { policy: Policy.Ask, rules: [], isFixed: true, off: null }

function decided(parts: readonly (Rule | undefined)[]): Decision {
  const rules = [...new Set(parts.filter((r): r is Rule => r?.gate !== undefined))]
  const isFixed = !parts.length || rules.length < new Set(parts).size
  return { policy: isFixed ? Policy.Ask : strictest(rules.map(r => r.gate as Gate)), rules, isFixed, off: null }
}

const offOr = (r: Rule | undefined, place: Place): Decision => (r?.gate ? decided([r]) : { policy: Policy.Off, rules: [], isFixed: true, off: place })

function replyTo(rules: readonly Rule[], app: ForgeApp, author: string): Decision {
  const comment = byPerson(rules, app, 'comment', author)
  if (comment?.act === 'ignore') return { policy: Policy.Off, rules: [], isFixed: true, off: comment }
  if (comment?.act === 'reply') return decided([comment])
  const answer = byPerson(rules, app, 'answer', author)
  return offOr(answer, { app, event: 'answer' })
}

const flaky = (rules: readonly Rule[], app: ForgeApp, which: string): Decision => offOr(find(rules, app, 'flaky', which), { app, event: 'flaky', which })

const isFix = (r: Rule): boolean => r.act === 'fix' || r.act === 'askFirst'

function reviewed(rules: readonly Rule[], app: ForgeApp, authors: readonly string[]): (Rule | undefined)[] {
  if (!authors.length) return live(rules, app, 'comment').map(r => (isFix(r) ? r : undefined))
  return authors.map(a => {
    const r = byPerson(rules, app, 'comment', a)
    return r && isFix(r) ? r : undefined
  })
}

function push(p: Sent, rules: readonly Rule[], app: ForgeApp, repo: string): Decision {
  const isRebase = p.rebase === 'clean' || p.rebase === 'conflict'
  const parts: (Rule | undefined)[] = isRebase ? [find(rules, app, 'behind', String(p.rebase))] : []
  if (!isRebase || Number(p.fresh) > 0) {
    const authors = Array.isArray(p.authors) ? p.authors.filter((a): a is string => typeof a === 'string') : []
    if (p.reason === 'review') parts.push(...reviewed(rules, app, authors))
    else if (p.reason === 'ci') parts.push(find(rules, app, 'fails', 'monitored'))
    if (p.isWatched !== true || (p.reason !== 'review' && p.reason !== 'ci')) parts.push(byRepo(rules, app, 'byhand', repo))
  }
  return decided(parts)
}

export function decide(p: Sent, rules: readonly Rule[]): Decision {
  const pr = isRecord(p.pr) ? p.pr : {}
  const app: ForgeApp = pr.forge === 'gitlab' ? ForgeApp.Gitlab : ForgeApp.Github
  const repo = `${str(pr.host)}/${str(pr.project)}`
  if ((p.kind === 'push' || p.kind === 'open') && !sameRepo(str(p.pushes_to), repo)) return ASKS
  switch (p.kind) {
    case 'reply':
      return replyTo(rules, app, str(rec(p.thread).author))
    case 'push':
      return push(p, rules, app, repo)
    case 'open':
      return decided([byRepo(rules, app, 'open', repo)])
    case 'retry':
      return flaky(rules, app, pr.isPipeline === true ? 'pipeline' : 'pr')
    case 'manual':
      return pr.isPipeline === true ? ASKS : offOr(find(rules, app, 'manual', 'pr'), { app, event: 'manual' })
    case 'move':
      return offOr(find(rules, app, 'pushed', 'local'), { app, event: 'pushed' })
    case 'follow':
      return offOr(find(rules, app, 'after', 'monitored'), { app, event: 'after' })
    case 'jira':
      return decided([find(rules, App.Jira, 'comment', REST)])
    case 'worktree': {
      const at = Object.values(ForgeApp).find(x => x === rec(p.tree).app)
      return at ? decided([find(rules, at, 'ends', 'unsaved')]) : ASKS
    }
    default:
      return ASKS
  }
}
