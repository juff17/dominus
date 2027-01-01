import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Rule } from '../../settings/automations.ts'
import { rulesWith } from '../../settings/rule-fixtures.test.ts'
import { pullUrl, REPO_NAME } from '../../../tests/fixtures/names.ts'
import type { World } from './engine.ts'
import type { Kind, Stored } from './types.ts'

process.env.AGENT_HUB_LOG_DIR ??= mkdtempSync(join(tmpdir(), 'engine-'))

const { fileStore, realClock } = await import('./engine.ts')

export const who = { session: 's-1', pane: '%3', tmux: '' }
export const pr = { key: 'github.com/jd/gizmo#77', url: pullUrl(77), number: 77, forge: 'github', repo: REPO_NAME, ref: '#77' }

export function fakeKind(over: Partial<Kind> = {}): Kind & { ran: Stored[] } {
  const ran: Stored[] = []
  return {
    ran,
    kinds: ['reply', 'retry', 'deploy', 'move'],
    isEditable: true,
    build: async req => ({ kind: String(req.kind), title: `Do ${req.kind}`, key: `${req.kind}:${req.thing ?? 1}`, pr, body: String(req.body ?? '') }),
    mustAsk: p => p.body === 'briefed',
    handBack: p => (p.kind === 'move' ? { message: 'Approved: the session moves' } : null),
    run: async p => {
      ran.push(structuredClone(p))
      if (p.body === 'fail') throw new Error('The forge said no')
      return { message: `Did ${p.kind}`, extra: { head: 'abc' } }
    },
    ...over,
  }
}

export const manual = { isOn: true }

export function world(kind: Kind, rules: () => readonly Rule[] = () => rulesWith()) {
  const root = mkdtempSync(join(tmpdir(), 'approvals-'))
  const dir = join(root, 'approvals')
  mkdirSync(dir)
  const w: World = {
    store: fileStore(dir),
    kind: name => (kind.kinds.includes(name) ? kind : undefined),
    exec: async () => ({ ok: true, out: '', err: '', exit: 0 }),
    fetch: async () => ({ ok: true, status: 200, text: async () => '' }),
    rules,
    mayRunManual: () => manual.isOn,
    env: {},
    now: () => 1000,
    clock: s => realClock(s),
  }
  return { w, dir, done: () => rmSync(root, { recursive: true, force: true }) }
}
