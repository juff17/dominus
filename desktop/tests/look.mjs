import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { changedRepo } from './changed-repo.mjs'
import { FEATURES, VIEWS } from './features.mjs'

const QUIET_MS = 300

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' }, size: { type: 'string', default: '1440x900' }, json: { type: 'boolean', default: false } } })

function listing() {
  if (values.json) return JSON.stringify(FEATURES.map(({ views, ...f }) => ({ ...f, views: Object.keys(views) })), null, 2)
  return FEATURES.flatMap(f => [`${f.id}: ${f.does}`, `  views   ${Object.keys(f.views).join(', ')}`, `  code    ${f.code.join(', ')}`, `  routes  ${f.routes.join(', ')}`, `  tests   ${f.tests.join(', ')}`, '']).join('\n')
}

function fail(message) {
  console.error(message)
  process.exit(2)
}

if (!positionals.length) {
  console.log(listing())
  process.exit(0)
}

const names = positionals.includes('all') ? [...VIEWS.keys()] : positionals
const unknown = names.filter(n => !VIEWS.has(n))
if (unknown.length) fail(`No view "${unknown.join('", "')}". Pick from ${[...VIEWS.keys()].join(', ')}, or all.`)
const [width, height] = (values.size ?? '').split('x').map(Number)
if (!width || !height) fail('--size is WIDTHxHEIGHT, such as 1440x900')
if (!values.out) fail('--out names the folder the screenshots go in')

const { isHeadless, launch, until } = await import('./harness.mjs')
if (isHeadless) fail('Screenshots need a display: install Xvfb (xvfb and x11-utils on Ubuntu), or run it outside a sandbox that blocks /tmp.')

const out = resolve(values.out)
mkdirSync(out, { recursive: true })
const t = await launch({ prepare: w => changedRepo(join(w.root, 'projects', 'api')) })
let bad = 0
try {
  t.page.setDefaultTimeout(10_000)
  await t.app.evaluate(
    ({ BrowserWindow, ipcMain }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setMinimumSize(1, 1)
      win.setSize(w, h)
      const handlers = ipcMain._invokeHandlers
      const real = handlers.get('api:call')
      globalThis.calls = []
      globalThis.waiting = 0
      globalThis.heardAt = performance.now()
      handlers.set('api:call', async (e, method, path, ...rest) => {
        const at = performance.now()
        globalThis.waiting++
        try {
          const reply = await real(e, method, path, ...rest)
          globalThis.calls.push({ method, path, status: reply.status, ms: Math.round(performance.now() - at) })
          return reply
        } finally {
          globalThis.waiting--
          globalThis.heardAt = performance.now()
        }
      })
    },
    [width, height],
  )
  await until('the window size', () => t.page.evaluate(([w, h]) => innerWidth === w && innerHeight === h, [width, height]))
  await t.d.call('POST', '/v1/tickets/refresh')
  await until('the sprint board', async () => (await t.d.get('/v1/tickets')).body.tickets?.length > 0, 30_000)
  for (const name of names) {
    await t.escape()
    // ast-grep-ignore: await-in-loop
    await t.allPages()
    await t.page.mouse.move(1, 1)
    await t.app.evaluate(() => void (globalThis.calls = []))
    const path = join(out, `${name}.png`)
    try {
      await VIEWS.get(name)(t)
      await t.page.evaluate(() => Promise.allSettled(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY).map(a => a.finished)))
      await until('the API calls to finish', () => t.app.evaluate((_, quiet) => !globalThis.waiting && performance.now() - globalThis.heardAt > quiet, QUIET_MS), 10_000)
      await t.page.screenshot({ path })
      console.log(path)
    } catch (err) {
      bad++
      console.error(`${name}: couldn't open it: ${err.message.split('\n').slice(0, 4).join(' ')}`)
      await t.page.screenshot({ path: join(out, `${name}-failed.png`) }).catch(() => {})
    }
    const calls = await t.app.evaluate(() => globalThis.calls)
    writeFileSync(join(out, `${name}.api.jsonl`), calls.map(c => `${JSON.stringify(c)}\n`).join(''))
  }
} finally {
  for (const f of readdirSync(t.w.root, { recursive: true, encoding: 'utf8' })) if (/^(desktop|dominusd)\.log$/.test(basename(f))) copyFileSync(join(t.w.root, f), join(out, basename(f)))
  await t.close()
}
console.log(`API calls and logs are beside them in ${out}`)
process.exit(bad ? 1 : 0)
