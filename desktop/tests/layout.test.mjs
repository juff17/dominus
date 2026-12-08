// The desktop app's layout at every window size: each screen, dialog and
// drawer, with the sidebar open and folded, from the smallest window the app
// allows to a large monitor, with long names in the data. Nothing a person
// should see may spill out of the window or out of a box that clips it,
// nothing may be cut off inside its own button, and no two controls may sit
// on top of each other. It measures the page rather than looking at it, so
// it runs headless too.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, until } from './harness.mjs'

let t
let page

// Smallest first: the window's minimum is 960×600 (src/main/main.ts).
// 960×1080 is half of a 1920×1080 screen, a window snapped to one side.
const SIZES = [
  [960, 600],
  [960, 1080],
  [1100, 700],
  [1280, 800],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
]
const LONG = 'Investigate why the nightly reconciliation job for the payments ledger drops rows when the upstream export arrives late and retries twice'

// Every problem found, by where it was found.
const problems = []

// In the page: what doesn't fit. Run in the renderer, so plain DOM code.
function measure() {
  const out = []
  const W = innerWidth
  const H = innerHeight
  const labelOf = el => {
    const label = el.getAttribute('aria-label') || el.getAttribute('data-testid') || (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} "${label}"`
  }
  const shown = el => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0
  }
  const scrolls = cs => /(auto|scroll)/.test(cs.overflowX + cs.overflowY)
  const ellipsis = el => {
    for (let e = el; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).textOverflow === 'ellipsis') return true
    return false
  }
  // Inside xterm the terminal draws its own rows; it is checked as one box.
  const inTerminal = el => !!el.closest('.xterm')
  const things = [...document.querySelectorAll('button, a, input, textarea, select, [role=tab], [role=option], h1, h2, h3, label, .chip, .pill, [role=tooltip], [role=dialog]')].filter(el => shown(el) && !inTerminal(el))

  // 1. The page itself never scrolls sideways.
  if (document.documentElement.scrollWidth > W + 1) out.push(`the page is ${document.documentElement.scrollWidth}px wide in a ${W}px window`)

  for (const el of things) {
    const r = el.getBoundingClientRect()
    // 2. Out of the window, unless a scrolling box holds it (it can be scrolled
    // to). A tooltip or dialog can't be scrolled to: any box that cuts it is wrong.
    const floats = el.matches('[role=tooltip], [role=dialog]')
    let clipped = null
    let reachable = false
    for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (scrolls(cs) && !floats) {
        reachable = true
        break
      }
      if (/(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY)) {
        const ar = a.getBoundingClientRect()
        if (r.right > ar.right + 1 || r.left < ar.left - 1 || r.bottom > ar.bottom + 1 || r.top < ar.top - 1) {
          clipped = a
          break
        }
      }
    }
    if (clipped && !ellipsis(el)) out.push(`${labelOf(el)} is cut off by ${labelOf(clipped)}`)
    if (!reachable && !clipped && (r.right > W + 1 || r.bottom > H + 1 || r.left < -1 || r.top < -1)) out.push(`${labelOf(el)} is outside the window (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)})`)
    // 3. Its own text doesn't fit in it.
    if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'tab') && !ellipsis(el) && !el.closest('.card') && el.scrollWidth > el.clientWidth + 2) out.push(`${labelOf(el)}: its text is ${el.scrollWidth}px in ${el.clientWidth}px`)
  }

  // 4. Words squeezed into a sliver, one or two to a line: wrapping isn't
  // overflow, so 2 and 3 miss it.
  for (const el of document.querySelectorAll('body *')) {
    if (inTerminal(el) || !shown(el)) continue
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim()
    if (text.split(/\s+/).length < 4) continue
    const r = el.getBoundingClientRect()
    const lh = Number.parseFloat(getComputedStyle(el).lineHeight) || 18
    if (r.width < 110 && r.height > lh * 3.5) out.push(`${labelOf(el)} is squeezed to ${Math.round(r.width)}px wide, ${Math.round(r.height / lh)} lines`)
  }

  // 5. No two controls overlap (a control inside another, a card holding
  // its own chips, is not an overlap). Each is taken as far as it shows: a
  // row scrolled past the bottom of its list is under the list's edge, not
  // on the form below it.
  const controls = things.filter(el => el.matches('button, input, textarea, select, [role=tab], [role=option]') && !el.classList.contains('scrim'))
  const topLayer = el => el.closest('[role=dialog], .drawer, [role=tooltip]')
  const seen = el => {
    const r = el.getBoundingClientRect()
    const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (!/(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY)) continue
      const c = a.getBoundingClientRect()
      box.left = Math.max(box.left, c.left)
      box.top = Math.max(box.top, c.top)
      box.right = Math.min(box.right, c.right)
      box.bottom = Math.min(box.bottom, c.bottom)
    }
    return box
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i]
      const b = controls[j]
      if (a.contains(b) || b.contains(a) || topLayer(a) !== topLayer(b)) continue
      // A row's × sits over its corner on purpose (app.css .x-row), above it.
      if (a.closest('.x-row') && a.closest('.x-row') === b.closest('.x-row')) continue
      const p = seen(a)
      const q = seen(b)
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left)
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
      if (x > 2 && y > 2) out.push(`${labelOf(a)} overlaps ${labelOf(b)} by ${Math.round(x)}×${Math.round(y)}px`)
    }
  }

  // 6. A highlight drawn in full: the focus ring of each control, focused
  // as the keyboard would, and the outline of each selected row. A box
  // that clips its overflow cuts off whatever is drawn past its edge, which
  // leaves a ring or border with sides missing.
  const before = document.activeElement
  const outlined = [...controls.filter(el => !el.disabled && el.tabIndex >= 0), ...document.querySelectorAll('.sel')].filter(shown)
  for (const el of new Set(outlined)) {
    if (el.matches('button, input, textarea, select, [role=tab], [role=option]')) el.focus({ preventScroll: true, focusVisible: true })
    const cs = getComputedStyle(el)
    const reach = cs.outlineStyle === 'none' ? 0 : Number.parseFloat(cs.outlineWidth) + Number.parseFloat(cs.outlineOffset)
    if (reach <= 0) continue
    const r = el.getBoundingClientRect()
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
      const ar = a.getBoundingClientRect()
      const box = { l: ar.left + a.clientLeft, t: ar.top + a.clientTop, r: ar.left + a.clientLeft + a.clientWidth, b: ar.top + a.clientTop + a.clientHeight }
      // Only sides the element itself is inside of: one scrolled half out
      // of view is where the scroll is, not a clipped ring.
      const cut = [
        r.left >= box.l - 0.5 && r.left - reach < box.l - 0.5 && 'left',
        r.right <= box.r + 0.5 && r.right + reach > box.r + 0.5 && 'right',
        r.top >= box.t - 0.5 && r.top - reach < box.t - 0.5 && 'top',
        r.bottom <= box.b + 0.5 && r.bottom + reach > box.b + 0.5 && 'bottom',
      ].filter(Boolean)
      if (cut.length) out.push(`${labelOf(el)}: its ${el.classList.contains('sel') ? 'selection outline' : 'focus ring'} is cut off on the ${cut.join(' and ')} by ${labelOf(a)}`)
      break
    }
  }
  if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  else document.activeElement?.blur()
  // The work keeps its room: a terminal narrower than this is no use, so
  // what's beside it has to give way first (app.css, the narrow window).
  for (const term of document.querySelectorAll('.term')) {
    const r = term.getBoundingClientRect()
    if (shown(term) && r.width > 0 && r.width < 440) out.push(`${labelOf(term)} is only ${Math.round(r.width)}px wide`)
  }
  return out
}

async function check(where) {
  // A frame for the layout to settle after the change that led here.
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
  for (const p of await page.evaluate(measure)) problems.push(`${where}: ${p}`)
}

async function resize(width, height) {
  await t.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height])
  await until(`a ${width}×${height} window`, async () => {
    const [w, h] = await page.evaluate(() => [innerWidth, innerHeight])
    return w === width && h === height
  })
}

const sidebar = () => page.locator('nav[aria-label=Dominus]').evaluate(n => n.getBoundingClientRect().width)
async function setSidebar(open) {
  if ((await sidebar()) > 64 === open) return
  await page.getByRole('button', { name: open ? 'Expand sidebar' : 'Collapse sidebar' }).click()
  await until('the sidebar', async () => ((await sidebar()) > 64) === open)
}

// Every screen and every state of it worth checking: a name, and how to get there.
const STATES = [
  ['board, lanes', async () => t.nav('board')],
  [
    'board, list',
    async () => {
      await t.nav('board')
      await page.getByRole('radio', { name: 'List' }).click()
    },
  ],
  [
    'board, working card tooltip',
    async () => {
      await t.nav('board')
      await page.getByRole('radio', { name: 'Lanes' }).click()
      await page.locator('section[aria-label=Working] [data-agent=s-work]').hover()
      await page.getByRole('tooltip').waitFor()
    },
  ],
  [
    'session, terminal',
    async () => {
      await page.mouse.move(1, 1)
      await t.nav('board')
      await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
      await page.getByTestId('terminal').waitFor()
    },
  ],
  [
    // flaky-test works in api, given a long branch and a deep, long path
    // (before()): the Changes tab with its files and diff, inline where
    // side by side has no room.
    'session, changes',
    async () => {
      await page.getByRole('tab', { name: /^Changes/ }).click()
      await page.getByTestId('diff-body').locator('.cd-pair, .cd-line').first().waitFor()
    },
  ],
  [
    'session, changes, compare against',
    async () => {
      await page.getByTestId('changes').getByRole('button', { name: /^Compare/ }).click()
      await page.getByRole('menu', { name: 'Compare against' }).waitFor()
    },
  ],
  [
    'session, changes, a note',
    async () => {
      await page.keyboard.press('Escape')
      await page.getByTestId('diff-body').locator('.cd-add').first().hover()
      await page.getByRole('button', { name: /^Note to flaky-test on line/ }).first().click()
      await page.locator('form[aria-label^="Note to flaky-test"]').waitFor()
    },
  ],
  [
    'session of the long-named agent',
    async () => {
      await page.locator('aside[aria-label=Agents] button').filter({ hasText: 'investigate' }).first().click()
      await page.getByTestId('session-title').waitFor()
    },
  ],
  [
    // Where the window is too narrow for it beside the terminal, the
    // Inspector shows over it from Details.
    'session, details',
    async () => {
      const details = page.getByRole('button', { name: 'Details' })
      if (await details.isVisible()) {
        await details.click()
        await page.locator('aside[aria-label=Inspector]').waitFor()
      }
    },
  ],
  ['monitors, running', async () => (await t.nav('monitors'), page.locator('[data-monitor="s-mon:t1"]').first().click())],
  [
    'monitors, PRs with the attach drawer',
    async () => {
      await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'PRs' }).click()
      await page.getByRole('button', { name: 'Refresh' }).click()
      const row = page.locator('tr[data-pr="https://github.com/jl/dotfiles/pull/44"]')
      await row.waitFor()
      if (!(await row.locator('input[type=checkbox]').isChecked())) await row.locator('input[type=checkbox]').check()
      await page.locator('aside[aria-label="Attach a monitor"]').waitFor()
    },
  ],
  [
    'monitors, pipelines',
    async () => {
      await page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Pipelines' }).click()
      await page.getByRole('button', { name: 'Refresh' }).click()
      await page.locator('[data-gate]').first().waitFor()
    },
  ],
  ['monitors, log watcher', async () => page.locator('nav[aria-label="Monitor views"] .tab').filter({ hasText: 'Log watcher' }).click()],
  [
    'approvals, a push and its diff',
    async () => {
      await t.nav('approvals')
      await page.locator('[data-proposal="1001-push-gad"]').click()
      await page.getByTestId('diff').first().waitFor()
    },
  ],
  [
    'approvals, a reply',
    async () => {
      await page.locator('[data-proposal="1002-reply-ci"]').click()
      await page.getByLabel('Body').waitFor()
    },
  ],
  [
    'approvals, a review comment',
    async () => {
      await page.locator('[data-proposal="1007-comment-ci"]').click()
      await page.getByTestId('comment-place').waitFor()
    },
  ],
  [
    'tickets, with a ticket open',
    async () => {
      await t.nav('tickets')
      await page.locator('[data-ticket=ENG-1]').click()
      await page.locator('aside[aria-label=ENG-1]').waitFor()
    },
  ],
  [
    'tickets, board picker',
    async () => {
      await page.getByRole('button', { name: 'Board…' }).click()
      await page.getByRole('dialog', { name: 'Pick a board' }).waitFor()
    },
  ],
  [
    'todo, with the hand-off bar',
    async () => {
      await t.escape()
      await t.nav('todo')
      await page.locator('[data-todo=a1]').getByRole('button', { name: 'Hand off' }).click()
      await page.locator('[aria-label="Hand off"]').waitFor()
    },
  ],
  ['diagrams', async () => (await t.nav('diagrams'), page.getByTestId('diagram-image').waitFor())],
  ['settings', async () => (await t.nav('settings'), page.locator('[data-setting]').first().waitFor())],
  [
    'settings, every section',
    async () => {
      for (const s of await page.locator('[data-section]').all()) {
        await s.click()
        await check(`settings › ${await s.innerText()}`)
      }
    },
  ],
  [
    'new agent dialog',
    async () => {
      await page.locator('nav[aria-label=Dominus]').getByRole('button', { name: 'New agent' }).click()
      await page.getByRole('dialog', { name: 'New agent' }).waitFor()
      await page.getByLabel('Task').fill(LONG)
    },
  ],
  [
    'palette',
    async () => {
      await t.escape()
      await page.keyboard.press('Control+k')
      await page.getByRole('dialog', { name: 'Search or run' }).waitFor()
    },
  ],
]

// Playwright's first line says only that it timed out; the call log's last
// lines say what was in the way.
const reason = e => {
  const lines = String(e).split('\n').map(l => l.trim()).filter(Boolean)
  return [lines[0], ...lines.slice(1).filter(l => /intercepts|not visible|not enabled|outside|waiting for/.test(l)).slice(-2)].join(' / ')
}

// api as a repo whose branch, long-named, changed a file deep in long
// folders and added one, with a line too long for any window.
function changedRepo(dir) {
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const deep = join(dir, 'services', 'payments-reconciliation', 'nightly-ledger-export')
  mkdirSync(deep, { recursive: true })
  const file = join(deep, 'retry-late-upstream-exports-twice-before-dropping.ts')
  const lines = Array.from({ length: 40 }, (_, i) => `export const step${i} = ${i}`)
  git('checkout', '-qb', 'main')
  writeFileSync(file, `${lines.join('\n')}\n`)
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('checkout', '-qb', 'investigate-why-the-nightly-reconciliation-job-drops-rows')
  writeFileSync(file, `${lines.map((l, i) => (i === 5 ? `${l} // ${LONG}` : i === 30 ? 'export const late = true' : l)).join('\n')}\n`)
  writeFileSync(join(dir, 'README.md'), `${LONG}\n`)
}

// LAYOUT_SIZES=960x600,1920x1080 checks only those sizes.
const only = process.env.LAYOUT_SIZES?.split(',').map(s => s.split('x').map(Number))
const sizes = only ?? SIZES

before(async () => {
  t = await launch()
  page = t.page
  // A step that can't be done fails in seconds, not Playwright's 30.
  page.setDefaultTimeout(5000)
  // Long names and text: an agent, a todo.
  const r = await t.d.call('POST', '/v1/agents?wait=true', { folder: join(t.w.root, 'projects', 'web'), prompt: LONG, inWorktree: false })
  assert.equal(r.body.isOk, true, r.body.message)
  assert.equal((await t.d.call('POST', '/v1/todos', { title: LONG, folder: join(t.w.root, 'projects', 'web') })).status, 201)
  await until('the long-named agent', async () => (await t.d.get('/v1/agents')).body.agents.some(a => a.prompt.startsWith('Investigate')))
  changedRepo(join(t.w.root, 'projects', 'api'))
  // The first read of the sprint board takes longer than a step may wait.
  await t.d.call('POST', '/v1/tickets/refresh')
  await until('the sprint board', async () => (await t.d.get('/v1/tickets')).body.tickets?.length > 0, 30000)
})

after(async () => {
  await t?.close()
})

for (const [width, height] of sizes) {
  test(`every screen fits a ${width}×${height} window, sidebar open and folded`, async () => {
    const from = problems.length
    await resize(width, height)
    for (const [name, go] of STATES) {
      try {
        await go()
      } catch (e) {
        problems.push(`${width}×${height}, ${name}: couldn't get there: ${reason(e)}`)
        await t.escape()
        continue
      }
      for (const open of [true, false]) {
        // A dialog covers the toggle.
        if (!(await page.locator('.scrim').count())) await setSidebar(open)
        await check(`${width}×${height}, sidebar ${(await sidebar()) > 64 ? 'open' : 'folded'}, ${name}`)
      }
    }
    await t.escape()
    const found = [...new Set(problems.slice(from))]
    assert.equal(found.length, 0, `${found.length} layout problems:\n${found.join('\n')}`)
  })
}
