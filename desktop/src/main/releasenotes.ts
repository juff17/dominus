import { errorMessage, logger } from '../../../backend/core/log.ts'
import { changelogUrl, compareVersions, isNewer } from '../../../backend/release/layout.ts'

const log = logger('desktop')

const TIMEOUT_MS = 10_000

type Release = { version: string; day: string; body: string }
export type ReleaseNotes = { have: string; releases: Release[] }

const withoutInternal = (body: string): string => body.replace(/^### Internal[^\S\n]*\n[\s\S]*?(?=^### |(?![\s\S]))/m, '').trim()

export function releasesBetween(changelog: string, have: string, want: string): Release[] {
  return changelog
    .replace(/\r\n/g, '\n')
    .split(/^(?=## \[)/m)
    .flatMap(section => {
      const head = /^## \[(\d+\.\d+\.\d+)\](?: - (\d{4}-\d{2}-\d{2}))?.*\n/.exec(section)
      if (!head || !isNewer(head[1], have) || isNewer(head[1], want)) return []
      return [{ version: head[1], day: head[2] ?? '', body: withoutInternal(section.slice(head[0].length)) }]
    })
    .sort((a, b) => compareVersions(b.version, a.version))
}

export async function fetchReleaseNotes(have: string, want: string, get: typeof fetch = fetch): Promise<ReleaseNotes> {
  const res = await get(changelogUrl(want), { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`CHANGELOG.md answered ${res.status}`)
  const releases = releasesBetween(await res.text(), have, want)
  if (!releases.some(r => r.version === want)) throw new Error('CHANGELOG.md has no section for the release')
  return { have, releases }
}

export async function loadReleaseNotes(have: string, want: string | undefined): Promise<ReleaseNotes | null> {
  if (!want) return null
  const t0 = Date.now()
  try {
    const notes = await fetchReleaseNotes(have, want)
    log.info('release notes read', { id: want, releases: notes.releases.length, ms: Date.now() - t0 })
    return notes
  } catch (err) {
    log.error('release notes not read', { id: want, err: errorMessage(err), ms: Date.now() - t0 })
    return null
  }
}
