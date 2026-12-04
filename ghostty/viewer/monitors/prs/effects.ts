// What the PRs view does to the world: finding clones, and starting a
// pr-babysit monitor on each PR the drawer attaches.

import type { MonitorSpec } from '../../../agents/launch.ts'
import type { Image } from '../../../core/images.ts'
import { errorMessage } from '../../../core/log.ts'
import { t } from '../../../core/text.ts'
import { refLabel } from '../../../services/monitors/rows.ts'
import { started } from '../state.ts'
import { type Ctx, log, spawnMonitor } from '../world.ts'
import { type AttachOptions, BRIEF_LABEL, attachLine, recordAttached } from '../../../services/monitors/attach.ts'
import { findCheckouts, repoKey } from '../../../services/monitors/checkout.ts'
import type { Pr } from '../../../services/monitors/forge.ts'

export function findClones({ s, io }: Ctx): void {
  const ms = io.now()
  const known = [...io.known(), ...s.agents.map(a => a.cwd)]
  s.checkouts = findCheckouts(known, io.home)
  log.debug('clones found', { ms: io.now() - ms, n: s.checkouts.size })
}

function startOne(c: Ctx, pr: Pr, o: AttachOptions, images: readonly Image[]): Promise<string> {
  const cwd = c.s.checkouts.get(repoKey(pr.host, pr.repo))
  if (!cwd) return Promise.resolve(t('monitors.notes.noCheckout', { repo: pr.repo }))
  const v = c.io.settings()
  const spec: MonitorSpec = {
    kind: 'monitor',
    skill: 'pr',
    target: pr.url,
    cwd,
    model: o.model,
    effort: o.effort,
    mode: v['newAgent.pr.mode'],
    chrome: v['newAgent.pr.chrome'] === 'on',
    extra: attachLine(o),
    ...(images.length ? { images: [...images] } : {}),
    typed: { label: BRIEF_LABEL, text: o.brief },
  }
  return spawnMonitor(c, spec, pr.url, { until: o.until })
}

// A PR already starting is left to the start under way.
export async function startAll(c: Ctx, all: readonly Pr[], o: AttachOptions, images: readonly Image[] = []): Promise<void> {
  const prs = all.filter(pr => !c.attaching.has(pr.url))
  for (const pr of prs) c.attaching.add(pr.url)
  c.s.note = { text: t('monitors.notes.starting', { n: prs.length ? prs.length : c.attaching.size }), tone: 'sub' }
  c.io.draw()
  if (!prs.length) return
  try {
    await attachAll(c, prs, o, images)
  } finally {
    for (const pr of prs) c.attaching.delete(pr.url)
  }
}

async function attachAll(c: Ctx, prs: readonly Pr[], o: AttachOptions, images: readonly Image[]): Promise<void> {
  const { s, io } = c
  const ok: Pr[] = []
  const failed: string[] = []
  for (const pr of prs) {
    const err = await startOne(c, pr, o, images)
    if (err) failed.push(`${refLabel(pr.forge, pr.repo, pr.number)}: ${err}`)
    else ok.push(pr)
  }
  if (ok.length) {
    try {
      s.attached = recordAttached(
        ok.map(p => p.url),
        o,
        io.now(),
        io.attachedFile,
      )
    } catch (err) {
      log.warn('attach records not written', { path: io.attachedFile, err: errorMessage(err) })
    }
    started(
      s,
      ok.map(p => p.url),
    )
  }
  const refs = ok.map(p => `${p.forge === 'gh' ? '#' : '!'}${p.number}`).join(', ')
  const startedText = ok.length ? t('monitors.notes.started', { n: ok.length, refs }) : ''
  s.note = failed.length
    ? { text: [startedText, t('monitors.notes.startFailed', { what: failed.join('; ') })].filter(Boolean).join(' · '), tone: 'bad' }
    : { text: startedText, tone: 'ok' }
}
