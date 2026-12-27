import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fetchReleaseNotes, releasesBetween } from './releasenotes.ts'

const changelog = `# Changelog

Intro.

## [0.4.0] - 2026-12-30

### New

- **Later.** Not asked for.

## [0.3.0] - 2026-12-20

### New

- **A.** Yes.

### Internal

- **Tests.** Faster.

## [0.2.1] - 2026-12-16

### Internal

- **Scripts.** Tidier.

### Fixed

- **B.** Works.

## [0.2.0] - 2026-12-14

- Plain.
`

test('every release after yours up to the new one, newest first, without its Internal group', () => {
  assert.deepEqual(releasesBetween(changelog, '0.2.0', '0.3.0'), [
    { version: '0.3.0', day: '2026-12-20', body: '### New\n\n- **A.** Yes.' },
    { version: '0.2.1', day: '2026-12-16', body: '### Fixed\n\n- **B.** Works.' },
  ])
  const section = (v: string) => `## [${v}] - 2026-12-20\n\n- Plain.\n\n`
  assert.deepEqual(releasesBetween(['0.9.0', '0.10.0', '0.2.0'].map(section).join(''), '0.1.0', '1.0.0').map(r => r.version), ['0.10.0', '0.9.0', '0.2.0'])
})

test('a release from before the groups keeps its plain bullets, and one with only Internal has none', () => {
  assert.deepEqual(releasesBetween(changelog, '0.1.0', '0.2.0'), [{ version: '0.2.0', day: '2026-12-14', body: '- Plain.' }])
  assert.equal(releasesBetween('## [1.0.0] - 2026-12-20\n\n### Internal\n\n- **A.** B.\n', '0.9.0', '1.0.0')[0].body, '')
})

test('this repo’s own changelog reads', () => {
  const own = readFileSync(join(import.meta.dirname, '../../../CHANGELOG.md'), 'utf8')
  const found = releasesBetween(own, '0.1.0', '0.2.0')
  assert.deepEqual(
    found.map(r => [r.version, r.day]),
    [['0.2.0', '2026-12-14']],
  )
  assert.match(found[0].body, /^- Approvals groups/)
})

test('the changelog is read at the new release’s tag; a failed read or a missing section throws', async () => {
  const asked: string[] = []
  const get = (status: number) =>
    (async (url: string) => {
      asked.push(url)
      return new Response(changelog, { status })
    }) as unknown as typeof fetch
  assert.equal((await fetchReleaseNotes('0.2.1', '0.3.0', get(200))).releases.length, 1)
  assert.deepEqual(asked, ['https://raw.githubusercontent.com/juff17/dominus/v0.3.0/CHANGELOG.md'])
  await assert.rejects(fetchReleaseNotes('0.2.1', '0.3.0', get(404)), /answered 404/)
  await assert.rejects(fetchReleaseNotes('0.2.1', '0.3.1', get(200)), /no section/)
})
