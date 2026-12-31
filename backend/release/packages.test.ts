import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { after, test } from 'node:test'

const box = mkdtempSync(join(tmpdir(), 'packages-'))
process.env.AGENT_HUB_LOG_DIR = join(box, 'logs')
const { packagesCurrent, packagesMissing, stagePackages, swapPackages } = await import('./packages.ts')

const bin = join(box, 'bin')
const calls = join(box, 'npm.log')
const realPath = process.env.PATH
process.env.PATH = `${bin}${delimiter}${realPath}`
after(() => {
  process.env.PATH = realPath
  rmSync(box, { recursive: true, force: true })
})

function npm(then = ''): void {
  mkdirSync(bin, { recursive: true })
  rmSync(calls, { force: true })
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh
echo "$*" >> "${calls}"
mkdir -p node_modules/electron
${then}
echo new > node_modules/which
echo "require('node:fs').writeFileSync('node_modules/electron/ran', '')" > node_modules/electron/install.js
echo '{}' > node_modules/.package-lock.json
`,
  )
  chmodSync(join(bin, 'npm'), 0o755)
}

const npmCalls = (): string[] => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : [])
const which = (dir: string): string => readFileSync(join(dir, 'node_modules', 'which'), 'utf8').trim()
const stages = (dir: string): string[] => readdirSync(dir).filter(n => n.startsWith('.packages-'))

function installed(dir: string, { isStale }: { isStale: boolean }): string {
  mkdirSync(join(dir, 'node_modules'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{}')
  writeFileSync(join(dir, 'node_modules', 'which'), 'old')
  const [lock, mark] = [join(dir, 'package-lock.json'), join(dir, 'node_modules', '.package-lock.json')]
  for (const file of [lock, mark]) writeFileSync(file, '{}')
  utimesSync(mark, 2000, 2000)
  utimesSync(lock, isStale ? 3000 : 1000, isStale ? 3000 : 1000)
  return dir
}

function checkout(stale: { root?: boolean; desktop?: boolean; diagrams?: boolean }) {
  const root = mkdtempSync(join(box, 'checkout-'))
  installed(root, { isStale: stale.root ?? false })
  const desktop = installed(join(root, 'desktop'), { isStale: stale.desktop ?? false })
  const diagrams = installed(join(root, 'plugins', 'diagram-pane'), { isStale: stale.diagrams ?? false })
  return { root, desktop, diagrams }
}

test('packages are current only when they were installed after the lockfile last changed', () => {
  assert.equal(packagesCurrent(join(box, 'none')), false)
  assert.equal(packagesCurrent(installed(join(box, 'fresh'), { isStale: false })), true)
  assert.equal(packagesCurrent(installed(join(box, 'stale'), { isStale: true })), false)
})

test('packages that match their lockfile are left alone, and npm never runs', () => {
  npm()
  const said: string[] = []
  assert.deepEqual(stagePackages(checkout({}).root, l => said.push(l)), [])
  assert.deepEqual([npmCalls(), said], [[], []])
})

test('a folder whose packages were never installed is left to the installer', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  rmSync(join(desktop, 'node_modules'), { recursive: true })
  assert.deepEqual(stagePackages(root, () => {}), [])
  assert.deepEqual(npmCalls(), [])
})

test('a package the backend needs is missing until its exact version is there', () => {
  const dir = installed(join(box, 'needs'), { isStale: false })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { zod: '4.6.7', '@acme/kit': '1.0.0' }, devDependencies: { knip: '1.0.0' } }))
  assert.deepEqual(packagesMissing(dir), ['zod', '@acme/kit'])
  for (const [name, version] of [['zod', '4.6.6'], ['@acme/kit', '1.0.0']]) {
    mkdirSync(join(dir, 'node_modules', name), { recursive: true })
    writeFileSync(join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }))
  }
  assert.deepEqual(packagesMissing(dir), ['zod'])
  assert.deepEqual(packagesMissing(join(box, 'nowhere')), [])
})

test('a checkout that never had the packages the backend needs gets them', () => {
  npm()
  const { root } = checkout({})
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { zod: '4.6.7' } }))
  rmSync(join(root, 'node_modules'), { recursive: true })
  swapPackages(stagePackages(root, () => {}), () => {})
  assert.deepEqual([which(root), stages(root), npmCalls().length], ['new', [], 1])
})

test('stale packages are installed beside the old ones, which stay until the switch', () => {
  npm()
  const { root, desktop, diagrams } = checkout({ root: true, desktop: true, diagrams: true })
  const staged = stagePackages(root, () => {})
  assert.deepEqual(npmCalls(), ['ci --no-audit --no-fund', 'ci --no-audit --no-fund', 'ci --omit=dev --no-audit --no-fund'])
  for (const dir of [root, desktop, diagrams]) assert.equal(which(dir), 'old')
  swapPackages(staged, () => {})
  for (const dir of [root, desktop, diagrams]) {
    assert.equal(which(dir), 'new')
    assert.deepEqual(stages(dir), [])
    assert.equal(packagesCurrent(dir), true)
  }
  assert.deepEqual([root, desktop, diagrams].map(d => existsSync(join(d, 'node_modules', 'electron', 'ran'))), [false, true, false], 'only desktop/ fetches Electron')
})

test('an install that fails keeps the old packages, leaves nothing behind and says why', () => {
  npm(`cat >&2 <<'OUT'
npm warn EBADENGINE Unsupported engine {
npm warn EBADENGINE   package: 'dominus'
npm error code ECONNREFUSED
npm error syscall connect
npm error errno ECONNREFUSED
npm error FetchError: request to http://127.0.0.1:9/a.tgz failed, reason: connect ECONNREFUSED 127.0.0.1:9
npm error     at ClientRequest.<anonymous> (index.js:130:14)
OUT
exit 1`)
  const { root, desktop, diagrams } = checkout({ desktop: true, diagrams: true })
  const said: string[] = []
  swapPackages(stagePackages(root, l => said.push(l)), l => said.push(l))
  for (const dir of [desktop, diagrams]) {
    assert.equal(which(dir), 'old')
    assert.deepEqual(stages(dir), [])
  }
  const why = 'FetchError: request to http://127.0.0.1:9/a.tgz failed, reason: connect ECONNREFUSED 127.0.0.1:9'
  assert.deepEqual(
    said.filter(l => l.includes('couldn’t')),
    [
      `  couldn’t install the npm packages of desktop/, so the old ones stay: ${why}. Run npm run setup in the checkout.`,
      `  couldn’t install the npm packages of plugins/diagram-pane/, so the old ones stay: ${why}. Run npm ci --omit=dev in plugins/diagram-pane.`,
    ],
  )
})

test('a switch that fails puts the old packages back', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  const staged = stagePackages(root, () => {})
  rmSync(join(staged[0].stage, 'node_modules'), { recursive: true })
  const said: string[] = []
  swapPackages(staged, l => said.push(l))
  assert.equal(which(desktop), 'old')
  assert.deepEqual(stages(desktop), [])
  assert.match(said.join('\n'), /couldn’t switch to the new npm packages of desktop\//)
})

test('a second restart that finds the packages already switched drops its own copy', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  const [first, second] = [stagePackages(root, () => {}), stagePackages(root, () => {})]
  swapPackages(first, () => {})
  writeFileSync(join(desktop, 'node_modules', 'which'), 'first')
  swapPackages(second, () => {})
  assert.equal(which(desktop), 'first')
  assert.deepEqual(stages(desktop), [])
})

test('packages linked from another checkout are replaced here and left whole there', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  const other = installed(join(box, 'other'), { isStale: false })
  rmSync(join(desktop, 'node_modules'), { recursive: true })
  symlinkSync(join(other, 'node_modules'), join(desktop, 'node_modules'))
  swapPackages(stagePackages(root, () => {}), () => {})
  assert.deepEqual([which(desktop), which(other)], ['new', 'old'])
})

test('a copy left by a restart that died goes after an hour', () => {
  npm()
  const { root, desktop } = checkout({})
  for (const name of ['.packages-dead', '.packages-busy']) mkdirSync(join(desktop, name))
  utimesSync(join(desktop, '.packages-dead'), 1000, 1000)
  swapPackages(stagePackages(root, () => {}), () => {})
  assert.deepEqual(stages(desktop), ['.packages-busy'])
})

test('a restart that died between the two renames gets its old packages back, then installs', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  mkdirSync(join(desktop, '.packages-dead'))
  renameSync(join(desktop, 'node_modules'), join(desktop, '.packages-dead', 'old'))
  utimesSync(join(desktop, '.packages-dead'), 1000, 1000)
  const staged = stagePackages(root, () => {})
  assert.equal(which(desktop), 'old')
  swapPackages(staged, () => {})
  assert.equal(which(desktop), 'new')
})

test('a lockfile pulled during the install still counts as changed at the next restart', () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  const staged = stagePackages(root, () => {})
  writeFileSync(join(desktop, 'package-lock.json'), '{"pulled":true}')
  swapPackages(staged, () => {})
  assert.equal(packagesCurrent(desktop), false)
})

test('a leftover that can’t be removed doesn’t stop an install', { skip: process.getuid?.() === 0 && 'root can remove anything' }, () => {
  npm()
  const { root, desktop } = checkout({ desktop: true })
  const stuck = join(desktop, '.packages-stuck')
  mkdirSync(join(stuck, 'inner'), { recursive: true })
  writeFileSync(join(stuck, 'inner', 'file'), '')
  chmodSync(join(stuck, 'inner'), 0o500)
  utimesSync(stuck, 1000, 1000)
  swapPackages(stagePackages(root, () => {}), () => {})
  chmodSync(join(stuck, 'inner'), 0o700)
  assert.equal(which(desktop), 'new')
})
