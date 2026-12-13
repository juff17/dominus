import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { row } from '../settings/catalog.ts'
import { skillChoices } from '../settings/rows.ts'
import { valid } from '../settings/settings.ts'
import { installedSkills, skillLine } from './skills.ts'

const put = (file: string, body: string) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, body)
}

test('the skills on offer are your own and those of plugins you turned on, each as its command', t => {
  const dir = mkdtempSync(join(tmpdir(), 'skills-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(installedSkills(dir), [], 'nothing installed')
  put(join(dir, 'skills', 'mine', 'SKILL.md'), '---\nname: my-work\ndescription: x\n---\nbody')
  put(join(dir, 'skills', 'plain', 'SKILL.md'), 'no front matter')
  mkdirSync(join(dir, 'skills', 'empty'))
  const on = join(dir, 'cache', 'acme', '1.0')
  const off = join(dir, 'cache', 'off', '1.0')
  put(join(on, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'acme' }))
  put(join(on, 'skills', 'deep-review', 'SKILL.md'), '---\nname: deep-review\n---\n')
  put(join(off, 'skills', 'hidden', 'SKILL.md'), '---\nname: hidden\n---\n')
  const bare = join(dir, 'cache', 'bare', '2.0')
  put(join(bare, 'skills', 'qa', 'SKILL.md'), '---\ndescription: y\n---\n')
  put(
    join(dir, 'plugins', 'installed_plugins.json'),
    JSON.stringify({
      version: 2,
      plugins: {
        'acme-tools@market': [{ scope: 'project', installPath: '/nowhere' }, { scope: 'user', installPath: on }],
        'off@market': [{ scope: 'user', installPath: off }],
        'bare@market': [{ scope: 'user', installPath: bare }],
      },
    }),
  )
  put(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: { 'acme-tools@market': true, 'off@market': false, 'bare@market': true } }))
  assert.deepEqual(
    installedSkills(dir).map(s => s.id),
    ['acme:deep-review', 'bare:qa', 'my-work', 'plain'],
  )
  assert.equal(skillLine('acme:deep-review'), '/acme:deep-review')
})

test('a skill row offers the Dominus skill first, then the rest, and keeps a chosen one that is gone', () => {
  const r = row('tickets.review.skill')
  assert.equal(r.default, 'dominus:review')
  const installed = [{ id: 'dominus:review' }, { id: 'acme:deep-review' }]
  assert.deepEqual(skillChoices(r, 'dominus:review', installed), [
    { value: 'dominus:review', label: 'review (Dominus)' },
    { value: 'acme:deep-review', label: 'acme:deep-review' },
  ])
  assert.deepEqual(skillChoices(r, 'acme:qa', installed).at(-1), { value: 'acme:qa', label: 'acme:qa (not installed)' })
  assert.ok(valid(r, 'acme:deep-review') && valid(r, 'my-work'))
  for (const bad of ['', '/acme:x', 'a b', 'a:b:c', 7]) assert.ok(!valid(r, bad), String(bad))
})

test('every ticket skill row warns about swapping out its own Dominus skill', () => {
  for (const [key, name] of [['tickets.handoff.skill', 'ticket-work'], ['tickets.review.skill', 'review'], ['tickets.test.skill', 'test']] as const) {
    const r = row(key)
    assert.ok(r.type === 'skill' && r.warn.includes(`Dominus's ${name} can change how tickets work`), key)
    assert.ok(!r.warn.includes('{'), key)
  }
})
