import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

let w
let page
let shot
let nav
let t

before(async () => {
  t = await launch()
  ;({ w, page, shot, nav } = t)
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
})

test('Changes: code colored by its language, from the whole file, plain where unknown', async () => {
  const api = join(w.root, 'projects', 'api')
  const git = (...a) => {
    const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const doc = n => ['const a = 1', '/**', ...Array.from({ length: 20 }, (_, i) => (i + 1 === n ? ' * changed doc' : ` * doc ${i + 1}`)), ' */', 'export const b = "two"', ''].join('\n')
  writeFileSync(join(api, 'a.ts'), doc(0))
  git('add', '.')
  git('commit', '-qm', 'Start')
  writeFileSync(join(api, 'a.ts'), doc(15))
  mkdirSync(join(api, 'bin'), { recursive: true })
  writeFileSync(join(api, 'bin', 'run'), '#!/usr/bin/env bash\necho "hi"\n')
  writeFileSync(join(api, 'notes.xyz'), 'if "plain" then\n')
  try {
    await nav('session')
    await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
    await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
    await page.getByRole('tab', { name: /^Changes/ }).click()
    const ch = page.getByTestId('changes')
    const files = ch.locator('nav[aria-label="Changed files"]')
    const body = page.getByTestId('diff-body')
    const open = async (name, text) => {
      await files.getByRole('button', { name }).click()
      await until(`${name} open`, async () => text.test(await body.innerText()))
    }
    for (const layout of ['Side by side', 'Inline']) {
      await ch.getByRole('radio', { name: layout }).click()
      await open(/a\.ts/, /changed doc/)
      await until(`a.ts colored, ${layout}`, async () => (await body.locator('.cd-add .hljs-comment').filter({ hasText: 'changed doc' }).count()) === 1)
      assert.ok(await body.locator('.cd-del .hljs-comment').filter({ hasText: 'doc 15' }).count())
      assert.ok(await body.locator('.hljs-comment').filter({ hasText: 'doc 13' }).count())
      await open(/run/, /echo/)
      await until(`bin/run colored, ${layout}`, async () => (await body.locator('.cd-add .hljs-string').filter({ hasText: '"hi"' }).count()) === 1)
      await open(/notes\.xyz/, /plain/)
      assert.equal(await body.locator('[data-diff-file="notes.xyz"] .cd-t span').count(), 0)
    }
    await open(/a\.ts/, /changed doc/)
    await shot('changes-colored')
    writeFileSync(join(api, 'notes.xyz'), 'edited by the agent\n')
    await until('an edit to an open file shows by itself', async () => /edited by the agent/.test(await body.innerText()), 15_000)
    assert.match(await body.innerText(), /changed doc/)
    assert.equal(await page.locator('.banner[role=alert]').count(), 0)
  } finally {
    for (const f of ['a.ts', 'bin', 'notes.xyz', '.git']) rmSync(join(api, f), { recursive: true, force: true })
    spawnSync('git', ['init', '-q', api])
  }
})
