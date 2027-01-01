import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { launch, until } from './harness.mjs'

const LINES = 3000
const SAME = [1201, 1800]
const MOST_DRAWN = 400
const FLAGGED = 2600
const LAYOUTS = { 'Side by side': '.cd-pair', Inline: '.cd-line' }

const isChanged = n => n % 4 === 0 && (n < SAME[0] || n > SAME[1])
const line = (n, isNew) => `export const value${n} = compute(${n}, ${isNew && isChanged(n) ? '"new"' : '"old"'})${n % 10 === 5 ? ` // ${'a long note '.repeat(30).trim()}` : ''}`
const BLANKS = [30, 31, 47]
const text = (isNew, top = []) => [...top, ...Array.from({ length: LINES }, (_, i) => (BLANKS.includes(i + 1) ? '' : line(i + 1, isNew)))].join('\n')

let t
let page
let long
let file
let body

before(async () => {
  t = await launch({
    prepare: w => {
      const api = join(w.root, 'projects', 'api')
      const git = (...a) => {
        const r = spawnSync('git', ['-C', api, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
        assert.equal(r.status, 0, r.stderr)
      }
      file = join(api, 'long.ts')
      const files = isNew => {
        writeFileSync(file, `${text(isNew)}\n`)
        writeFileSync(join(api, 'zed.ts'), `export const zed = ${isNew ? 2 : 1}\n`)
      }
      files(false)
      git('add', '.')
      git('commit', '-qm', 'Start')
      files(true)
      const flags = join(w.box.env.XDG_STATE_HOME, 'agent-hub', 'flags')
      mkdirSync(flags, { recursive: true })
      writeFileSync(join(flags, 's-done.json'), JSON.stringify({ at: Date.now(), files: {}, flags: [{ path: 'long.ts', start: FLAGGED, end: FLAGGED, kind: 'rule', why: 'Is this the agreed value?', text: line(FLAGGED, true) }] }))
    },
  })
  ;({ page } = t)
  const { d, nav } = t
  await d.call('PATCH', '/v1/settings', { 'approvals.flags': true })
  await nav('session')
  await page.locator('aside[aria-label=Agents] [data-agent=s-done]').click()
  await page.getByTestId('session-title').filter({ hasText: 'login-bug' }).waitFor()
  await page.getByRole('tab', { name: /^Changes/ }).click()
  body = page.getByTestId('diff-body')
  long = body.locator('[data-diff-file="long.ts"]')
  await long.locator('[data-row]').first().waitFor()
})

after(async () => {
  await t?.close()
})

beforeEach(async () => {
  await t.escape()
  await body.evaluate(el => el.scrollTo(0, 0))
  await until('the first line', () => shows(1))
})

const pick = name => page.getByTestId('changes').getByRole('radio', { name }).click()
const rowOf = n => long.locator('[data-row]').filter({ hasText: new RegExp(`value${n} `) })
const copySelection = async () => {
  await t.app.evaluate(({ clipboard }) => clipboard.writeText('nothing copied'))
  await page.keyboard.press('Control+C')
  const text = await until('the copied text', async () => {
    const said = await t.app.evaluate(({ clipboard }) => clipboard.readText())
    return said !== 'nothing copied' && said
  })
  await page.evaluate(() => getSelection().empty())
  return text
}
const drawn = () => long.locator('[data-row]').count()

const rowAt = n =>
  body.evaluate((el, name) => {
    const box = el.getBoundingClientRect()
    const row = [...el.querySelectorAll('[data-row]')].find(r => r.textContent.includes(name))
    const at = row?.getBoundingClientRect()
    return at && at.bottom > box.top && at.top < box.bottom ? at.top - box.top : null
  }, `value${n} `)
const shows = async n => (await rowAt(n)) !== null

const goTo = async n => {
  await until(`line ${n} on screen`, async () => {
    if (await shows(n)) return true
    await body.evaluate((el, part) => {
      const file = el.querySelector('[data-diff-file="long.ts"]')
      const seen = [...file.querySelectorAll('[data-row]')].flatMap(r => {
        const at = r.getBoundingClientRect()
        const found = /value(\d+) /.exec(r.textContent)
        return found && at.bottom > 0 && at.top < innerHeight ? [Number(found[1])] : []
      })
      const by = seen.length ? (part.n - seen[seen.length >> 1]) * (file.offsetHeight / part.lines) : (part.n / part.lines) * file.offsetHeight - el.scrollTop
      el.scrollBy(0, by)
    }, { n, lines: LINES })
    return false
  })
}

for (const [name, row] of Object.entries(LAYOUTS)) {
  test(`${name}: a long file draws only the lines near the screen, in color, at its whole height`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    await until('the first lines colored', async () => (await long.locator('.cd-t .hljs-keyword').count()) > 0)
    assert.ok((await drawn()) < MOST_DRAWN, `${await drawn()} rows drawn`)
    assert.ok((await long.evaluate(el => el.offsetHeight)) > (LINES - 700) * 20)
    await goTo(LINES)
    assert.ok((await drawn()) < MOST_DRAWN, `${await drawn()} rows drawn at the end`)
    await until('the last lines colored', () => rowOf(LINES).first().locator('.hljs-keyword').count())
    assert.equal(await rowOf(1).count(), 0)
  })

  test(`${name}: scrolling never moves a line by more than the scroll, down or back up over lines never drawn`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    await goTo(2400)
    for (const by of [-170, 170]) {
      const jumps = await body.evaluate(async (el, step) => {
        const painted = () => new Promise(done => requestAnimationFrame(() => setTimeout(done)))
        const top = el.getBoundingClientRect().top
        const bad = []
        for (let i = 0; i < 80; i++) {
          const mid = [...el.querySelectorAll('[data-row]')].find(r => r.getBoundingClientRect().top > top + 300)
          const was = mid.getBoundingClientRect().top
          el.scrollBy(0, step)
          await painted()
          await painted()
          const moved = mid.getBoundingClientRect().top - was
          if (Math.abs(moved + step) > 1) bad.push(`${mid.textContent.slice(0, 40)} moved ${moved}`)
        }
        return bad
      }, by)
      assert.deepEqual(jumps, [])
    }
  })

  test(`${name}: the keys go to a change and to a flag that were never drawn`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    await page.locator('nav[aria-label="Changed files"]').getByRole('button', { name: /zed\.ts/ }).click()
    const zed = body.locator('[data-diff-file="zed.ts"]')
    await zed.locator('[data-row]').first().waitFor()
    await page.keyboard.press('p')
    await zed.locator('.cd-cur').waitFor()
    await page.keyboard.press('p')
    await long.locator('.cd-cur').waitFor()
    await until('the last change of the long file', () => shows(LINES))
    await body.evaluate(el => el.scrollTo(0, 0))
    await until('the first line', () => shows(1))
    await page.keyboard.press('f')
    const flag = long.locator('.fl-note')
    await until('the flag on screen', () => shows(FLAGGED))
    assert.match(await flag.innerText(), /Is this the agreed value\?/)
    assert.ok((await long.locator('.cd-flagged').count()) > 0)
  })

  test(`${name}: lines that aren’t drawn copy as they do drawn, blank ones too`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    const copied = async isDrawn => {
      const isPicked = await long.evaluate((el, want) => {
        const block = el.querySelector('[data-block]')
        if (Boolean(block.querySelector('[data-row]')) !== want) return false
        getSelection().selectAllChildren(block)
        return true
      }, isDrawn)
      return isPicked && copySelection()
    }
    const drawnText = await copied(true)
    const twice = n => (name === 'Inline' ? [line(n, false)] : [line(n, false), line(n, false)])
    const blanks = name === 'Inline' ? ['', ''] : ['', '', '', '']
    assert.ok(drawnText.includes([...twice(29), ...blanks, line(32, false), line(32, true), ...twice(33)].join('\n')), drawnText.slice(-3000))
    await goTo(2000)
    const awayText = await until('the first lines to leave', () => copied(false))
    assert.deepEqual(awayText.split('\n'), drawnText.split('\n'))
  })

  test(`${name}: a line in view stays put while the file changes far above it`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    try {
      await goTo(2400)
      const was = await rowAt(2400)
      for (const count of [3, 70]) {
        const top = Array.from({ length: count }, (_, i) => `// note ${count} ${i} ${'long words '.repeat(i % 5 ? 1 : 40)}`)
        writeFileSync(file, `${text(true, top)}\n`)
        await until(`${count} more lines`, async () => new RegExp(`\\+${600 + count}\\b`).test(await long.locator('.cd-head').innerText()))
        await until('the new line numbers', async () => (await rowOf(2400).last().locator('.cd-n').allInnerTexts()).includes(String(2400 + count)))
        assert.ok(Math.abs((await rowAt(2400)) - was) <= 1, `${count} lines above moved it from ${was} to ${await rowAt(2400)}`)
      }
    } finally {
      writeFileSync(file, `${text(true)}\n`)
    }
    await until('the file as it was', async () => (await rowOf(2400).last().locator('.cd-n').last().innerText()) === '2400')
  })

  test(`${name}: text copies whole across lines that aren’t drawn`, async () => {
    await pick(name)
    await long.locator(row).first().waitFor()
    await rowOf(3).first().locator('.hljs-keyword').first().waitFor()
    await rowOf(3).first().locator('.cd-t').first().click({ position: { x: 1, y: 5 } })
    await goTo(2900)
    await rowOf(2901).first().locator('.hljs-keyword').first().waitFor()
    await rowOf(2901).first().locator('.cd-t').first().click({ position: { x: 1, y: 5 }, modifiers: ['Shift'] })
    const copied = await copySelection()
    const lines = copied.split('\n').filter(Boolean)
    const wanted = Array.from({ length: 2898 }, (_, i) => i + 3).filter(n => !BLANKS.includes(n) && (n < 1204 || n > 1800)).flatMap(n => (isChanged(n) ? [line(n, false), line(n, true)] : name === 'Inline' ? [line(n, true)] : [line(n, true), line(n, true)]))
    const got = lines.filter(l => l.startsWith('export'))
    const at = wanted.findIndex((l, i) => l !== got[i])
    assert.deepEqual([got.length, at, got[at]], [wanted.length, -1, undefined], `line ${at} should be ${wanted[at]}`)
  })
}

test('a note to the agent keeps its words and the cursor while its line is far off screen', async () => {
  await pick('Inline')
  const add = long.locator('.cd-line.cd-add').first()
  await add.hover()
  await add.locator('.cd-plus').click()
  const note = page.getByRole('textbox', { name: /^Note to/ })
  await note.fill('Half a thought')
  await goTo(2800)
  assert.equal(await note.inputValue(), 'Half a thought')
  assert.equal(await note.evaluate(el => el === document.activeElement), true)
  await body.evaluate(el => el.scrollTo(0, 0))
  await note.press('Escape')
})

test('a note keeps its box, the cursor and the focus while the agent adds lines above it', async () => {
  await pick('Inline')
  const target = rowOf(200).last()
  await goTo(200)
  await target.hover()
  await target.locator('.cd-plus').click()
  const note = page.getByRole('textbox', { name: /^Note to/ })
  await note.fill('Half a thought')
  await note.evaluate(el => {
    el.setSelectionRange(4, 4)
    globalThis.noteBox = el
  })
  try {
    for (const count of [1, 70]) {
      writeFileSync(file, `${text(true, Array.from({ length: count }, (_, i) => `// ${i}`))}\n`)
      await until(`${count} more lines`, async () => new RegExp(`\\+${600 + count}\\b`).test(await long.locator('.cd-head').innerText()))
      await until('the note under its line’s new place', () => long.evaluate((el, n) => [...el.querySelectorAll('.cd-line.cd-add, .cd-line')].some(x => x.children[1]?.textContent === '200' && x.textContent.includes(`value${n} `)), 200 - count))
      assert.deepEqual(await note.evaluate(el => [el === globalThis.noteBox, el === document.activeElement, el.value, el.selectionStart]), [true, true, 'Half a thought', 4], `${count} lines`)
    }
  } finally {
    writeFileSync(file, `${text(true)}\n`)
  }
  await until('the file as it was', async () => (await rowOf(200).last().locator('.cd-n').last().innerText()) === '200')
  await note.press('Escape')
})

test('unchanged lines open in place, and a folded file comes back', async () => {
  await pick('Inline')
  await goTo(SAME[0] - 1)
  const gap = long.locator('.cd-gap').filter({ hasText: /597 unchanged/ })
  await gap.scrollIntoViewIfNeeded()
  const edge = SAME[0] - 1
  const was = await rowAt(edge)
  await gap.click()
  await until('the lines it hid', () => shows(SAME[0] + 3))
  assert.ok(Math.abs((await rowAt(edge)) - was) <= 1, 'the lines above it stay')
  await goTo(1500)
  const fold = long.locator('button[aria-expanded]').first()
  await fold.click()
  await until('folded', async () => (await drawn()) === 0)
  await fold.click()
  await until('open again', async () => (await drawn()) > 0)
  const viewed = long.getByRole('checkbox', { name: 'Viewed' })
  await viewed.check()
  await until('Viewed folds it', async () => (await drawn()) === 0)
  await viewed.uncheck()
  await until('and unticking opens it', async () => (await drawn()) > 0)
})

test('the current change stays the same one in the other layout, and the keys go on from it', async () => {
  const isAt = n => until(`change ${n} to be current`, async () => (await long.locator('.cd-cur').allInnerTexts()).some(said => said.includes(`value${n} `)))
  await pick('Side by side')
  await long.locator('.cd-pair').first().waitFor()
  await page.locator('nav[aria-label="Changed files"]').getByRole('button', { name: /zed\.ts/ }).click()
  await body.locator('[data-diff-file="zed.ts"] [data-row]').first().waitFor()
  await page.keyboard.press('p')
  await page.keyboard.press('p')
  await isAt(LINES)
  await page.keyboard.press('p')
  await isAt(LINES - 4)
  await pick('Inline')
  await isAt(LINES - 4)
  await page.keyboard.press('p')
  await isAt(LINES - 8)
})
