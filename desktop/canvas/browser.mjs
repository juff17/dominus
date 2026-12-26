import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { VENDOR, fromDesktop } from './paths.mjs'

const { chromium } = fromDesktop('playwright')
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' }
export const REACT = { 'react@18.3.1': 'react.production.min.js', 'react-dom@18.3.1': 'react-dom.production.min.js' }
export const RUNTIME = join(VENDOR, 'support.js')
export const LOOK = { colorScheme: 'dark', deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'America/New_York' }

function installedChromium() {
  if (existsSync(chromium.executablePath())) return undefined
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright')
  const builds = existsSync(cache) ? readdirSync(cache).filter(d => d.startsWith('chromium_headless_shell-')).sort() : []
  const found = builds.reverse().map(d => join(cache, d, 'chrome-headless-shell-linux64/chrome-headless-shell')).find(existsSync)
  if (!found) throw new Error('No Chromium: run npx playwright install chromium-headless-shell in desktop/')
  return found
}

export const launch = () => chromium.launch({ executablePath: installedChromium(), args: ['--no-sandbox', '--font-render-hinting=none'] })

export async function serve(dir, extra = {}) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
    const file = extra[path] ?? join(dir, path)
    if (path === '/' || !existsSync(file)) {
      res.writeHead(404)
      return res.end()
    }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }
}

export async function openBoard(browser, url, file, { width, height }) {
  const context = await browser.newContext({ ...LOOK, viewport: { width: Math.max(width, 200), height: Math.max(height, 100) } })
  const page = await context.newPage()
  const problems = []
  page.on('pageerror', e => problems.push(`board error: ${e.message}`))
  page.on('response', r => r.url().startsWith(url) && r.status() >= 400 && problems.push(`missing ${r.url().slice(url.length)}`))
  await page.route(u => !u.href.startsWith(url), route => {
    const hit = Object.entries(REACT).find(([name]) => route.request().url().includes(name))
    return hit ? route.fulfill({ path: join(VENDOR, hit[1]), contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' } }) : route.abort()
  })
  await page.goto(`${url}/${file}`)
  await page.locator('.ds-root').first().waitFor({ timeout: 15000 }).catch(() => problems.push('the board did not render'))
  await page.waitForTimeout(250)
  return { page, problems, close: () => context.close() }
}

export const still = { animations: 'disabled', caret: 'hide' }

export async function inParallel(items, jobs, run) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) await run(item)
    }),
  )
}
