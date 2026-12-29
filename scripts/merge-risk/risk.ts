export type PrFile = { filename: string; status: string; additions: number; deletions: number; patch?: string; previous_filename?: string }
export const Risk = { Low: 'low', High: 'high' } as const
export type Risk = (typeof Risk)[keyof typeof Risk]
export type Verdict = { risk: Risk; kind: string; why: string }

const DOCS = /^(README\.md|docs\/(?!constraints\.md$)[^/]+\.md|changelog\.d\/[^/]+\.md)$/
const TEST = /(^|\/)(tests?|__tests__)\/|\.test\.[^/]+$/
const MANIFEST = /(^|\/)package(-lock)?\.json$/
const LOCK = /(^|\/)package-lock\.json$/
const DEPENDABOT = 'dependabot[bot]'
const SKIP = /\b(?:test|it|describe)\.(?:skip|only|todo)\b|\bskip\s*:\s*(?!false\b)\S/
const VERSION = /^[-+]\s*"([^"]+)":\s*"[~^]?(\d+)\.(\d+)\.(\d+)"/

const unseen = (f: PrFile): string => `GitHub shows no changed lines for ${f.filename}`
const high = (why: string): Verdict => ({ risk: Risk.High, kind: 'review', why })

function patchesOnly(f: PrFile): string | null {
  if (LOCK.test(f.filename)) return null
  if (!f.patch) return unseen(f)
  const changed = f.patch.split('\n').filter(l => /^[-+](?![-+])/.test(l))
  const was = new Map<string, number[]>()
  for (const l of changed) {
    const m = VERSION.exec(l)
    if (!m) return `${f.filename} changes more than versions: ${l.slice(0, 80)}`
    const v = [Number(m[2]), Number(m[3]), Number(m[4])]
    if (l.startsWith('-')) was.set(m[1] ?? '', v)
    else {
      const old = was.get(m[1] ?? '')
      if (!old || old[0] !== v[0] || old[1] !== v[1]) return `${m[1]} moves past a patch release`
    }
  }
  return null
}

export function judge(files: readonly PrFile[], author: string): Verdict {
  if (!files.length) return high('the PR changes no files')
  if (files.some(f => f.status === 'renamed' || f.status === 'removed')) return high('it moves or deletes files')
  if (files.every(f => DOCS.test(f.filename))) return { risk: Risk.Low, kind: 'docs', why: 'only docs and changelog files' }
  if (files.every(f => TEST.test(f.filename) || f.filename.startsWith('changelog.d/'))) {
    const shrinks = files.find(f => f.deletions > 0)
    if (shrinks) return high(`it removes lines from ${shrinks.filename}`)
    const blank = files.find(f => !f.patch)
    if (blank) return high(unseen(blank))
    const skips = files.find(f => (f.patch ?? '').split('\n').some(l => l.startsWith('+') && SKIP.test(l)))
    if (skips) return high(`it skips a test in ${skips.filename}`)
    return { risk: Risk.Low, kind: 'tests', why: 'only adds tests' }
  }
  if (author === DEPENDABOT && files.every(f => MANIFEST.test(f.filename))) {
    if (files.every(f => LOCK.test(f.filename))) return high('it changes only the lockfile, which can move any version')
    const bad = files.map(patchesOnly).find(Boolean)
    return bad ? high(bad) : { risk: Risk.Low, kind: 'patches', why: 'only patch releases of dependencies' }
  }
  return high('it changes code, CI, the installer or a skill, which always comes to you')
}

export type Run = { conclusion: string | null; status: string; createdAt: string; event: string }

export function mainIsGreen(runs: readonly Run[], now: number, days = 14): string | null {
  const since = now - days * 24 * 3600 * 1000
  const recent = runs.filter(r => Date.parse(r.createdAt) >= since && r.status === 'completed' && r.conclusion !== 'cancelled' && r.conclusion !== 'skipped')
  if (!recent.length) return `main has no finished runs in the last ${days} days`
  if (!runs.some(r => Date.parse(r.createdAt) < since)) return `main's runs don't reach back ${days} days yet`
  const red = recent.filter(r => r.conclusion !== 'success')
  return red.length ? `main went red ${red.length} time${red.length === 1 ? '' : 's'} in the last ${days} days` : null
}
