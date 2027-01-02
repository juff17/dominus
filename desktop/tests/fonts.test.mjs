import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { launch, until } from './harness.mjs'

let t
let page
let cdp

const WITHOUT_THEM = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include>/etc/fonts/fonts.conf</include>
  <selectfont><rejectfont>
    <pattern><patelt name="family"><string>Noto Sans</string></patelt></pattern>
    <pattern><patelt name="family"><string>JetBrains Mono</string></patelt></pattern>
  </rejectfont></selectfont>
</fontconfig>
`

before(async () => {
  t = await launch({
    prepare: w => {
      w.env.FONTCONFIG_FILE = join(w.root, 'fonts.conf')
      writeFileSync(w.env.FONTCONFIG_FILE, WITHOUT_THEM)
    },
  })
  ;({ page } = t)
  await page.addInitScript(() => {
    window.svgs = []
    const make = URL.createObjectURL.bind(URL)
    URL.createObjectURL = blob => {
      if (blob.type === 'image/svg+xml') window.svgs.push(blob)
      return make(blob)
    }
    new MutationObserver((_, watcher) => {
      if (!document.getElementById('app')?.firstChild) return
      watcher.disconnect()
      window.facesAtFirst = [...document.fonts].map(f => `${f.family.replaceAll('"', '')} ${f.weight} ${f.status}`)
    }).observe(document, { childList: true, subtree: true })
  })
  await page.reload()
  await page.getByTestId('connection').filter({ hasText: 'live' }).waitFor()
  cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
})
after(() => t?.close())

async function drawnIn(selector) {
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
  return fonts.map(f => `${f.familyName}${f.isCustomFont ? ', shipped' : ''}`)
}

test('every shipped font is loaded before the first thing is drawn', async () => {
  const faces = ['Noto Sans', 'JetBrains Mono'].flatMap(family => [400, 500, 600].map(weight => `${family} ${weight} loaded`))
  assert.deepEqual([...new Set(await page.evaluate(() => window.facesAtFirst))], faces)
})

test('without either font installed, the app and its terminal use the shipped ones', async () => {
  await t.nav('board')
  assert.match((await drawnIn('h1')).join(), /^Noto Sans.*, shipped$/)
  await page.locator('section[aria-label="Needs you"] [data-agent=s-perm]').click()
  await until('text in the terminal', async () => (await page.locator('.xterm-rows').first().innerText()).trim())
  const row = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.xterm-rows > div')]
    const at = rows.findIndex(r => /[a-z]/i.test(r.textContent))
    rows[at].id = 'terminal-row'
    return at
  })
  assert.ok(row >= 0)
  assert.match((await drawnIn('#terminal-row span')).join(), /^JetBrains Mono.*, shipped$/)
})

test('a diagram is drawn with the shipped font, in the picture too', async () => {
  await t.nav('diagrams')
  await page.getByTestId('diagram-image').waitFor()
  const isSame = await page.evaluate(async () => {
    const svg = await window.svgs.at(-1).text()
    const pixels = async source => {
      const image = new Image()
      image.src = `data:image/svg+xml,${encodeURIComponent(source)}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      canvas.getContext('2d').drawImage(image, 0, 0)
      return canvas.toDataURL()
    }
    return (await pixels(svg)) === (await pixels(svg.replace(/@font-face \{[^}]*\}/g, '')))
  })
  assert.equal(isSame, false)
})
