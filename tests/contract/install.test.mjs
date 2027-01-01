import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { REPO, sandbox } from '../harness.mjs'

const STUBS = {
  sudo: '[ "$1" = -v ] || "$@"',
  'apt-get': ':',
  snap: '[ "$1" = list ] && exit 1; :',
  curl: 'echo "echo claude installer ran >> \\"$LOG\\""',
  'dpkg-query': ':',
  'apt-cache': 'printf "Package: %s\\nVersion: 1.0\\nInstalled-Size: 100\\nSize: 2000\\n" "$3"',
  claude: 'case "$*" in *"list --json"*) echo "[]" ;; esac',
  npm: 'echo "npm ran in $(pwd)" >> "$LOG"',
  apparmor_parser: ':',
}

const { ELECTRON, electronGlob, needsProfile } = await import('../../install/walkthrough/probe.ts')
const { packagesCurrent } = await import('../../backend/release/packages.ts')
const { appCommand } = await import(join(REPO, 'backend', 'release', 'layout.ts'))
const { BWRAP_COPY, BWRAP_PROFILE, BWRAP_SETTINGS } = await import('../../install/walkthrough/old-sandbox.ts')
const ELECTRON_NPM = [
  ...(packagesCurrent(join(REPO, 'desktop')) && existsSync(ELECTRON) ? [] : ['npm ci --no-audit --no-fund']),
  ...(existsSync(ELECTRON) && needsProfile('dev') ? ['sudo apparmor_parser -r', 'sudo tee /etc/apparmor.d/dominus-dev'] : []),
]
const ROOT_NPM = packagesCurrent(REPO) ? [] : ['npm ci --no-audit --no-fund']

const CLAUDE_INSTALLER = `mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "claude $*" >> "$LOG"\\ncase "$*" in *"list --json"*) echo "[]" ;; esac\\n' > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"`

function stubs(box, bodies) {
  const bin = join(box.root, 'stub-bin')
  for (const [name, body] of Object.entries(bodies)) {
    if (body === undefined) continue
    const path = box.write(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$LOG"\n${body}\n`)
    chmodSync(path, 0o755)
  }
  return bin
}

const NO_DESKTOP = { asked: true, desktop: false }

/**
 * @param {string[]} args
 * @param {{ claude?: boolean, more?: Record<string, string | undefined>, env?: Record<string, string | undefined>, before?: (box: ReturnType<typeof sandbox>) => void, box?: ReturnType<typeof sandbox>, answers?: object | null }} [options]
 */
function install(args, { claude = true, more = {}, env: extra = {}, before, box = sandbox('install'), answers = NO_DESKTOP } = {}) {
  if (answers) box.write(join(box.config, 'dominus', 'install.json'), `${JSON.stringify({ version: 1, ...answers })}\n`)
  const bin = stubs(box, { ...(claude ? STUBS : { ...STUBS, claude: undefined, curl: `cat <<'EOF'\n${CLAUDE_INSTALLER}\nEOF` }), ...more })
  const log = join(box.root, 'calls.log')
  const env = { ...box.env, LOG: log, DOMINUS_SYSTEM_ROOT: join(box.root, 'system'), PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ...extra }
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k]
  before?.(box)
  const r = spawnSync('bash', [join(REPO, 'install.sh'), ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] })
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  return { r, calls, box }
}

const TOOLKITS = [
  'claude plugin marketplace add anthropics/claude-plugins-official',
  'claude plugin install pr-review-toolkit@claude-plugins-official --scope user',
  'claude plugin install playwright@claude-plugins-official --scope user',
]

const MARKET = box => join(box.home, '.local', 'share', 'dominus', 'current')

function assertDevLayout(home) {
  const root = join(home, '.local', 'share', 'dominus')
  assert.ok(!lstatSync(root).isSymbolicLink(), '~/.local/share/dominus is a folder')
  assert.equal(readlinkSync(join(root, 'versions', 'dev')), REPO)
  assert.equal(readlinkSync(join(root, 'current')), join('versions', 'dev'))
  assert.equal(readlinkSync(join(root, 'backend')), join('current', 'backend'))
  assert.equal(realpathSync(join(root, 'backend', 'bin', 'dominusd')), join(REPO, 'backend', 'bin', 'dominusd'), 'the hooks’ old path still reaches the backend')
  assert.equal(readlinkSync(join(home, '.local', 'bin', 'dominus')), join(root, 'current', 'backend', 'bin', 'dominus'))
}

const changes = calls => calls.filter(c => /^(sudo|apt-get|snap install|curl|npm ci|claude plugin (install|update|marketplace add))\b/.test(c))

test('without a terminal or --yes, it shows the review and installs nothing', () => {
  const { r, calls, box } = install([])
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /The following will be installed:/)
    assert.match(r.stdout, /Run \.\/install\.sh in a terminal to approve this, or pass --yes\./)
    assert.deepEqual(changes(calls), [])
    assert.ok(!existsSync(join(box.home, '.local', 'share', 'dominus')), 'nothing linked')
  } finally {
    box.cleanup()
  }
})

test('with no answers yet, the desktop app is picked, and the review lists it', () => {
  const { r, calls, box } = install([], { answers: null })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout.replace(/\x1b\[[0-9;]*m/g, ''), /^Desktop app {2}built in desktop\/, run from this checkout$/m)
    assert.deepEqual(changes(calls), [])
  } finally {
    box.cleanup()
  }
})

test('approved, it installs what is missing in order, with one sudo, then links and adds the plugin', () => {
  const { r, calls, box } = install(['--yes'])
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(changes(calls), [
      ...ROOT_NPM,
      'sudo -v',
      'sudo apt-get update',
      'apt-get update',
      'sudo apt-get install -y tmux jq imagemagick libsecret-tools',
      'apt-get install -y tmux jq imagemagick libsecret-tools',
      `claude plugin marketplace add ${MARKET(box)}`,
      'claude plugin install dominus@dominus --scope user',
      'npm ci --omit=dev --no-audit --no-fund',
      'claude plugin install diagram-pane@dominus --scope user',
      ...TOOLKITS,
      ...ELECTRON_NPM,
    ])
    assert.ok(calls.includes(`npm ran in ${join(REPO, 'plugins', 'diagram-pane')}`), calls.join('\n'))
    assertDevLayout(box.home)
    assert.match(r.stdout, /Need to get 8 kB of archives/)
  } finally {
    box.cleanup()
  }
})

test('on a machine without Claude Code, Dominus tells you to install it yourself and does not run its installer', () => {
  const { r, calls, box } = install(['--yes'], { claude: false })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stdout, /Install these coding agents yourself first \(Dominus does not install them\):.*Claude Code \(claude\)/)
    assert.ok(!changes(calls).includes('curl -fsSL https://claude.ai/install.sh'))
    assert.ok(!changes(calls).some(c => c.startsWith('claude plugin install ')))
  } finally {
    box.cleanup()
  }
})

test('the walkthrough’s npm ci keeps the dev tools, since it replaces node_modules whole', () => {
  const box = sandbox('install')
  try {
    const bin = stubs(box, { npm: STUBS.npm })
    const log = join(box.root, 'calls.log')
    const checkout = join(box.root, 'checkout')
    mkdirSync(checkout)
    const r = spawnSync('bash', ['-c', 'source "$1"; HERE=$2 NODE=$3; ensure_packages', 'bash', join(REPO, 'install.sh'), checkout, process.execPath], {
      env: { ...box.env, LOG: log, DOMINUS_SYSTEM_ROOT: join(box.root, 'system'), PATH: `${bin}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['npm ci --no-audit --no-fund', `npm ran in ${checkout}`])
  } finally {
    box.cleanup()
  }
})

test('packages are installed when any the backend needs is missing, with or without a terminal, and not again', () => {
  const box = sandbox('install')
  try {
    const bin = stubs(box, { npm: STUBS.npm })
    const log = join(box.root, 'calls.log')
    const checkout = join(box.root, 'checkout')
    const ran = () => {
      writeFileSync(log, '')
      const r = spawnSync('bash', ['-c', 'source "$1"; HERE=$2 NODE=true mode=all KIND=dev; run_walkthrough plan', 'bash', join(REPO, 'install.sh'), checkout], {
        env: { ...box.env, LOG: log, DOMINUS_SYSTEM_ROOT: join(box.root, 'system'), PATH: `${bin}:/usr/bin:/bin` },
        encoding: 'utf8',
      })
      assert.equal(r.status, 0, r.stderr)
      return readFileSync(log, 'utf8').includes('npm ci')
    }
    for (const name of ['@inquirer/prompts', 'sherpa-onnx-node']) mkdirSync(join(checkout, 'node_modules', name), { recursive: true })
    assert.equal(ran(), true)
    mkdirSync(join(checkout, 'node_modules', 'zod'))
    assert.equal(ran(), false)
  } finally {
    box.cleanup()
  }
})

function packages({ kind = 'dev', names = ['@inquirer/prompts', 'sherpa-onnx-node', 'zod'], markAt = 0, npm = STUBS.npm } = {}) {
  const box = sandbox('install')
  const at = join(box.root, 'version')
  for (const name of names) box.write(join(at, 'node_modules', name, 'index.js'), 'old')
  symlinkSync(join(REPO, 'backend'), join(at, 'backend'))
  box.write(join(at, 'package.json'), '{}')
  box.write(join(at, 'package-lock.json'), '{}')
  utimesSync(join(at, 'package-lock.json'), 2000, 2000)
  if (markAt) {
    box.write(join(at, 'node_modules', '.package-lock.json'), '{}')
    utimesSync(join(at, 'node_modules', '.package-lock.json'), markAt, markAt)
  }
  const log = box.write(join(box.root, 'calls.log'), '')
  const r = spawnSync('bash', ['-c', 'source "$1"; HERE=$2 NODE=$4 KIND=$3; ensure_packages', 'bash', join(REPO, 'install.sh'), at, kind, process.execPath], {
    env: { ...box.env, LOG: log, AT: at, PATH: `${stubs(box, { npm })}:/usr/bin:/bin` },
    encoding: 'utf8',
  })
  const calls = readFileSync(log, 'utf8')
  const zod = join(at, 'node_modules', 'zod', 'index.js')
  const has = { zod: existsSync(zod) ? readFileSync(zod, 'utf8') : '', stages: readdirSync(at).filter(n => n.startsWith('.packages-')).length }
  box.cleanup()
  return { status: r.status, said: r.stderr, hasRunNpm: calls.includes('npm'), calls, has }
}

test('packages from an npm ci that was cut off, or from before the lockfile changed, are installed again in a checkout', () => {
  assert.equal(packages().hasRunNpm, true, 'npm writes node_modules/.package-lock.json last, so without it the folders can be half empty')
  assert.equal(packages({ markAt: 1000 }).hasRunNpm, true, 'the lockfile changed after the install')
  assert.equal(packages({ markAt: 3000 }).hasRunNpm, false)
})

const NPM_CI = 'rm -rf node_modules; mkdir -p node_modules/zod; printf new > node_modules/zod/index.js; echo "zod was $(cat "$AT/node_modules/zod/index.js" 2>/dev/null)" >> "$LOG"'

test('a checkout’s packages stay as they are until the new ones are whole, also when npm fails or is cut off', () => {
  const done = packages({ markAt: 1000, npm: `${NPM_CI}; echo "{}" > node_modules/.package-lock.json` })
  assert.deepEqual([done.status, done.has], [0, { zod: 'new', stages: 0 }])
  assert.match(done.calls, /^zod was old$/m, 'the running backend still had its packages while npm worked')
  const failed = packages({ markAt: 1000, npm: `${NPM_CI}; echo "npm error network down" >&2; exit 1` })
  assert.deepEqual([failed.status, failed.has], [1, { zod: 'old', stages: 0 }])
  assert.match(failed.said, /the old ones stay: network down/)
  const cut = packages({ markAt: 1000, npm: `${NPM_CI}; kill -KILL $PPID $$` })
  assert.notEqual(cut.status, 0)
  assert.equal(cut.has.zod, 'old')
})

test('a release never runs npm: it goes on with its own packages, and one that lacks some stops and says so', () => {
  const whole = packages({ kind: 'release' })
  assert.deepEqual([whole.status, whole.said, whole.hasRunNpm], [0, '', false])
  const lacking = packages({ kind: 'release', names: ['zod'] })
  assert.deepEqual([lacking.status, lacking.hasRunNpm], [1, false])
  assert.match(lacking.said, /This release is missing packages/)
})

function profiling(sudo) {
  const box = sandbox('install')
  const script = `source "$1"
cat() { if [[ \${1:-} == /proc/sys/* ]]; then echo 1; else command cat "$@"; fi; }
sudo() { printf '%s\\n' "$*" >>"$LOG"; ${sudo}; }
allow_electron_sandbox dominus-made-up /made/up/electron`
  const log = box.write(join(box.root, 'calls.log'), '')
  const r = spawnSync('bash', ['-c', script, 'bash', join(REPO, 'install.sh')], { env: { ...box.env, LOG: log, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
  const calls = readFileSync(log, 'utf8').trim().split('\n')
  box.cleanup()
  return { status: r.status, said: r.stderr, calls }
}

test('an AppArmor profile goes on disk only once it is loaded, because the next run takes one on disk as done', () => {
  assert.deepEqual(profiling('command cat >/dev/null'), { status: 0, said: '', calls: ['apparmor_parser -r', 'tee /etc/apparmor.d/dominus-made-up'] })
  const failed = profiling('return 1')
  assert.deepEqual([failed.status, failed.calls], [1, ['apparmor_parser -r']])
  assert.match(failed.said, /run the installer again where sudo works/)
})

test('a plugin installed already is updated, since Claude Code runs a copy made when it was installed', () => {
  const listed = 'case "$*" in "plugin list --json") echo \'[{"id":"dominus@dominus","scope":"user"}]\' ;; *"list --json"*) echo "[]" ;; esac'
  const { r, calls, box } = install(['--yes'], { more: { claude: listed } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    const plugin = changes(calls).filter(c => c.startsWith('claude plugin') && !c.includes('diagram-pane') && !TOOLKITS.includes(c))
    assert.deepEqual(plugin, [`claude plugin marketplace add ${MARKET(box)}`, 'claude plugin update dominus@dominus --scope user'])
  } finally {
    box.cleanup()
  }
})

const AGY = { asked: true, desktop: false, coders: ['antigravity'] }

test('picking AGY installs its plugin from the version in use, and none of Claude Code’s', () => {
  const { r, calls, box } = install(['--yes'], { answers: AGY, more: { agy: ':' } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stdout, /AGY \(Antigravity\) plugin/)
    const plugin = calls.filter(c => /^(agy|claude) plugin (install|enable)/.test(c))
    assert.equal(plugin.length, 2, plugin.join('\n'))
    assert.match(plugin[0], /^agy plugin install \S+\/dominus-agy\.\w+$/)
    assert.equal(plugin[1], 'agy plugin enable dominus')
  } finally {
    box.cleanup()
  }
})

test('an AGY plugin that can’t be installed says how to do it by hand, and the install goes on', () => {
  const { r, box } = install(['--yes'], { answers: AGY, more: { agy: 'exit 1' } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stderr, /couldn't install the AGY plugin: run agy plugin install \S+\/plugins\/antigravity/)
    assert.match(r.stdout, /==> Done/)
  } finally {
    box.cleanup()
  }
})

test('every repo plugin installed already is updated on a re-run, diagram-pane too', () => {
  const ids = '[{"id":"dominus@dominus","scope":"user"},{"id":"diagram-pane@dominus","scope":"user"}]'
  const listed = `case "$*" in "plugin list --json") echo '${ids}' ;; *"list --json"*) echo "[]" ;; esac`
  const { r, calls, box } = install(['--yes'], { more: { claude: listed } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    const plugin = changes(calls).filter(c => c.startsWith('claude plugin') && !TOOLKITS.includes(c))
    assert.deepEqual(plugin, [
      `claude plugin marketplace add ${MARKET(box)}`,
      'claude plugin update dominus@dominus --scope user',
      'claude plugin update diagram-pane@dominus --scope user',
    ])
  } finally {
    box.cleanup()
  }
})

const tree = dir => readdirSync(dir, { recursive: true }).map(String)

test('--links only links: no questions, sudo or installers', () => {
  const { r, calls, box } = install(['--links'])
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(changes(calls), [])
    assertDevLayout(box.home)
  } finally {
    box.cleanup()
  }
})

for (const [kind, name] of [['release', '1.2.3'], ['checkout', 'dev']])
  test(`a ${kind} installed again through the current link, as the README says for --reconfigure, stays the version in use`, () => {
    const box = sandbox('install')
    try {
      const root = join(box.home, '.local', 'share', 'dominus')
      const source = kind === 'release' ? join(root, 'versions', name) : join(box.root, 'checkout')
      for (const part of ['install.sh', '.env.example', 'install', 'backend', 'theme']) cpSync(join(REPO, part), join(source, part), { recursive: true })
      if (kind === 'checkout') {
        mkdirSync(join(source, '.git'))
        mkdirSync(join(root, 'versions'), { recursive: true })
        symlinkSync(source, join(root, 'versions', name))
      }
      symlinkSync(join('versions', name), join(root, 'current'))
      const r = spawnSync('bash', [join(root, 'current', 'install.sh'), '--links'], { env: { ...box.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 60_000 })
      assert.equal(r.status, 0, r.stderr + r.stdout)
      assert.equal(readlinkSync(join(root, 'current')), join('versions', name))
      assert.equal(realpathSync(join(root, 'current')), realpathSync(source))
    } finally {
      box.cleanup()
    }
  })

test('~/.config/ghostty is left as it is, links into a folder this repo no longer has too', () => {
  const config = ['.config', 'ghostty']
  const { r, box } = install(['--links'], {
    before: b => {
      mkdirSync(join(b.home, ...config, 'core'), { recursive: true })
      symlinkSync(join(REPO, 'ghostty', 'config.ghostty'), join(b.home, ...config, 'config.ghostty'))
      symlinkSync(join(REPO, 'ghostty', 'core', 'log.ts'), join(b.home, ...config, 'core', 'log.ts'))
    },
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(tree(join(box.home, ...config)).sort(), ['config.ghostty', 'core', join('core', 'log.ts')])
    assert.equal(readlinkSync(join(box.home, ...config, 'core', 'log.ts')), join(REPO, 'ghostty', 'core', 'log.ts'))
  } finally {
    box.cleanup()
  }
})

test('an unknown argument, or a target without --links, is refused', () => {
  const a = install(['ghostty'])
  const b = spawnSync('bash', [join(REPO, 'install.sh')], { env: { ...a.box.env, DOMINUS_TARGET: a.box.root }, encoding: 'utf8' })
  try {
    assert.equal(a.r.status, 1)
    assert.match(a.r.stderr, /unknown argument: ghostty/)
    assert.equal(b.status, 1)
    assert.match(b.stderr, /DOMINUS_TARGET only goes with --links/)
  } finally {
    a.box.cleanup()
  }
})

const onlyBackup = root => {
  const stamps = readdirSync(root)
  assert.equal(stamps.length, 1, stamps.join(', '))
  return join(root, stamps[0])
}

test('a folder in the way goes to the backups in the state folder, outside the checkout', () => {
  const { r, box } = install(['--links'], {
    before: b => b.write(join(b.home, '.local', 'share', 'dominus', 'note'), 'mine\n'),
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    const backup = onlyBackup(join(box.state, 'dominus', 'backups'))
    assert.equal(readFileSync(join(backup, 'dominus', 'note'), 'utf8'), 'mine\n')
    assertDevLayout(box.home)
  } finally {
    box.cleanup()
  }
})

test('a dry run (DOMINUS_TARGET with --links) writes only under the target', () => {
  const box = sandbox('install')
  const target = join(box.root, 'target')
  const { r } = install(['--links'], {
    box,
    answers: null,
    env: { DOMINUS_TARGET: target, DOMINUS_ENV_FILE: undefined },
    before: b => {
      b.write(join(target, '.local', 'share', 'dominus', 'note'), 'mine\n')
      b.write(join(target, '.config', 'dominus', 'prompts', 'task.md'), '')
      b.write(join(target, '.config', 'dominus', 'prompts', 'ticket.md'), 'my ticket rules\n')
    },
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    assertDevLayout(target)
    assert.ok(!existsSync(join(target, '.config', 'dominus', 'prompts', 'task.md')), 'a blank prompt file is dropped')
    assert.equal(readFileSync(join(target, '.config', 'dominus', 'prompts', 'ticket.md'), 'utf8'), 'my ticket rules\n', 'your instructions are kept')
    assert.ok(existsSync(join(target, '.config', 'dominus', '.env')), '.env under the target')
    assert.ok(existsSync(join(onlyBackup(join(target, '.local', 'state', 'dominus', 'backups')), 'dominus', 'note')))
    for (const real of [join(box.config, 'dominus'), join(box.state, 'dominus'), join(box.home, '.config'), join(box.home, '.local')])
      assert.ok(!existsSync(real), `${real} was written`)
  } finally {
    box.cleanup()
  }
})

function runningDaemon(box, isDominusd) {
  const child = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)', ...(isDominusd ? ['daemon/dominusd.ts'] : [])], { stdio: ['pipe', 'pipe', 'ignore'] })
  child.stdin.on('error', () => {})
  box.write(join(box.runtime, 'agent-hub', 'dominusd.pid'), `${child.pid}\n`)
  return child
}
const isRunning = child => child.exitCode === null && child.signalCode === null
const answers = child =>
  new Promise(resolve => {
    child.once('exit', () => resolve(false))
    child.stdout.once('data', () => resolve(true))
    child.stdin.write('still there?')
  })
const ended = child =>
  new Promise(resolve => {
    if (!isRunning(child)) return resolve(true)
    child.once('exit', () => resolve(true))
    setTimeout(() => resolve(false), 5000).unref()
  })

test('a dry run leaves the running dominusd alone, and only a real run stops it for the next client to start the new one', async () => {
  const box = sandbox('install')
  const daemon = runningDaemon(box, true)
  try {
    const dry = install(['--links'], { box, env: { DOMINUS_TARGET: join(box.root, 'target'), DOMINUS_ENV_FILE: undefined } })
    assert.equal(dry.r.status, 0, dry.r.stderr)
    assert.ok(await answers(daemon), 'links.sh may stop dominusd only when DEST is the real home folder and the pid is still a dominusd. A dry run must never touch the user’s running service.')
    const real = install(['--links'], { box })
    assert.equal(real.r.status, 0, real.r.stderr)
    assert.equal(await ended(daemon), true, 'a real run stops the old dominusd, so the next client starts the new one')
  } finally {
    daemon.kill()
    box.cleanup()
  }
})

test('a real run leaves alone a process that now holds an old dominusd’s pid', async () => {
  const box = sandbox('install')
  const other = runningDaemon(box, false)
  try {
    const { r } = install(['--links'], { box })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(await answers(other), 'links.sh may stop dominusd only when DEST is the real home folder and the pid is still a dominusd. Check /proc/<pid>/cmdline before the kill, since the pid may belong to another program now.')
  } finally {
    other.kill()
    box.cleanup()
  }
})

test('a .env whose last line has no newline gets the missing keys on lines of their own', () => {
  const box = sandbox('install')
  try {
    const root = join(box.root, 'repo')
    box.write(join(root, '.env.example'), 'JIRA_SITE=\nJIRA_TOKEN=\n')
    const env = box.write(join(root, '.env'), 'JIRA_SITE=acme')
    const lib = join(REPO, 'backend', 'bin', 'dominus-lib.sh')
    const r = spawnSync('bash', ['-c', 'source "$1"; copy_env_example "$2" "$3"', 'bash', lib, root, env], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(env, 'utf8'), 'JIRA_SITE=acme\nJIRA_TOKEN=\n')
  } finally {
    box.cleanup()
  }
})

test('a .env made from .env.example can be read by its owner alone, since it will hold the Jira token', () => {
  const box = sandbox('install')
  try {
    const root = join(box.root, 'repo')
    box.write(join(root, '.env.example'), 'JIRA_SITE=\nJIRA_TOKEN=\n')
    chmodSync(join(root, '.env.example'), 0o644)
    const env = join(box.config, 'dominus', '.env')
    const lib = join(REPO, 'backend', 'bin', 'dominus-lib.sh')
    const r = spawnSync('bash', ['-c', 'umask 022; source "$1"; copy_env_example "$2" "$3"', 'bash', lib, root, env], { env: box.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(env, 'utf8'), 'JIRA_SITE=\nJIRA_TOKEN=\n')
    assert.equal(
      statSync(env).mode & 0o777,
      0o600,
      'The .env made from .env.example was not 0600. Keep umask 077 and chmod 600 in copy_env_example, because this file will hold the Jira token and other keys.',
    )
  } finally {
    box.cleanup()
  }
})

test('the PATH hint shows only without ~/.local/bin on PATH, with the fix for the shell', () => {
  const box = sandbox('install')
  const hint = (shell, path = '/usr/bin:/bin') =>
    spawnSync('bash', ['-c', 'source "$1"; path_hint', 'bash', join(REPO, 'install.sh')], {
      encoding: 'utf8',
      env: { HOME: box.home, PATH: path, SHELL: `/usr/bin/${shell}` },
    }).stdout
  assert.equal(hint('bash', `${box.home}/.local/bin:/usr/bin:/bin`), '')
  assert.match(hint('bash'), /Add it to ~\/\.bashrc with:\n {6}echo 'export PATH="\$HOME\/\.local\/bin:\$PATH"' >> ~\/\.bashrc && source ~\/\.bashrc/)
  assert.match(hint('zsh'), />> ~\/\.zshrc && source ~\/\.zshrc/)
  writeFileSync(join(box.home, '.profile'), 'if [ -d "$HOME/.local/bin" ] ; then\n    PATH="$HOME/.local/bin:$PATH"\nfi\n')
  assert.match(
    hint('bash'),
    /Your next login adds it\. For this terminal, run:\n {6}export PATH="\$HOME\/\.local\/bin:\$PATH"\n$/,
    'Ubuntu’s ~/.profile puts ~/.local/bin on PATH only when it is there at login, so on a new machine the terminal that ran the install can’t find dominus or claude until it exports PATH itself.',
  )
  writeFileSync(join(box.home, '.bash_profile'), '')
  assert.match(hint('bash'), /Add it to ~\/\.bashrc/)
})

test('--help prints the whole header, down to its last override', () => {
  const r = spawnSync('bash', [join(REPO, 'install.sh'), '--help'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^dominus installer\./)
  assert.match(r.stdout, /DOMINUS_BACKUP=/)
  assert.doesNotMatch(r.stdout, /set -euo pipefail|^#/m)
})

test('a dominus marketplace at a checkout moves to current, and its plugins are installed from there again', () => {
  const ids = '[{"id":"dominus@dominus","scope":"user"},{"id":"diagram-pane@dominus","scope":"user"}]'
  const listed = `case "$*" in "plugin marketplace list --json") echo '[{"name":"dominus","installLocation":"/elsewhere/dominus"},{"name":"claude-plugins-official"}]' ;; "plugin list --json") echo '${ids}' ;; *"list --json"*) echo "[]" ;; esac`
  const { r, calls, box } = install(['--yes'], { more: { claude: listed } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stdout, /dominus marketplace: \/elsewhere\/dominus -> /)
    const plugin = calls.filter(c => c.startsWith('claude plugin') && !c.includes('list') && !c.includes('official') && !TOOLKITS.includes(c))
    assert.deepEqual(plugin, [
      'claude plugin marketplace remove dominus',
      `claude plugin marketplace add ${MARKET(box)}`,
      'claude plugin install dominus@dominus --scope user',
      'claude plugin install diagram-pane@dominus --scope user',
    ])
  } finally {
    box.cleanup()
  }
})

test('an old install, ~/.local/share/dominus linked to a checkout, becomes a folder with the checkout as versions/dev', () => {
  const { r, box } = install(['--links'], {
    before: b => {
      mkdirSync(join(b.home, '.local', 'share'), { recursive: true })
      symlinkSync('/old/checkout', join(b.home, '.local', 'share', 'dominus'))
    },
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /unlink {2}~\/\.local\/share\/dominus \(it linked to \/old\/checkout/)
    assertDevLayout(box.home)
  } finally {
    box.cleanup()
  }
})

test('a release, unpacked in versions/, becomes current: no versions/dev, its .env in ~/.config/dominus', () => {
  const box = sandbox('install')
  try {
    const root = join(box.home, '.local', 'share', 'dominus')
    const release = join(root, 'versions', '9.9.9')
    mkdirSync(release, { recursive: true })
    const files = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'buffer' })
    const copy = spawnSync('sh', ['-c', 'tar --null --no-recursion --ignore-failed-read -cf - -T - | tar -xf - -C "$1"', 'sh', release], { cwd: REPO, input: files.stdout })
    assert.equal(copy.status, 0, String(copy.stderr))
    spawnSync('rm', ['-rf', join(release, 'tests')])
    box.write(join(release, 'VERSION'), '9.9.9\n')
    const run = spawnSync('bash', [join(release, 'install.sh'), '--links'], { env: { ...box.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, DOMINUS_ENV_FILE: '' }, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr + run.stdout)
    assert.match(run.stdout, /release install/)
    assert.equal(readlinkSync(join(root, 'current')), join('versions', '9.9.9'))
    assert.equal(readlinkSync(join(root, 'backend')), join('current', 'backend'))
    assert.ok(!existsSync(join(root, 'versions', 'dev')), 'no checkout linked')
    assert.ok(existsSync(join(box.config, 'dominus', '.env')), '.env outside the version, so an update keeps it')
  } finally {
    box.cleanup()
  }
})

const LAYOUT_FILE = ['backend', 'services', 'data', 'layout.json']

/**
 * @param {'release' | 'checkout'} kind
 * @param {{ layout: number, use?: string }} inUse
 */
function besideNewerData(kind, { layout, use = 'ln -sfn "versions/$2" "$DOMINUS_HOME/current"' }) {
  const box = sandbox('install')
  const root = join(box.home, '.local', 'share', 'dominus')
  const now = join(root, 'versions', '9.0.0')
  box.write(join(now, ...LAYOUT_FILE), JSON.stringify({ layout }))
  chmodSync(box.write(join(now, 'backend', 'bin', 'dominus'), `#!/bin/sh\necho "$*" >>'${box.root}/used'\n${use}\n`), 0o755)
  symlinkSync(join('versions', '9.0.0'), join(root, 'current'))
  const source = kind === 'release' ? join(root, 'versions', '1.2.3') : join(box.root, 'checkout')
  for (const part of ['install.sh', '.env.example', 'install', 'backend', 'theme']) cpSync(join(REPO, part), join(source, part), { recursive: true })
  if (kind === 'checkout') mkdirSync(join(source, '.git'))
  const r = spawnSync('bash', [join(source, 'install.sh'), '--links'], { env: { ...box.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, encoding: 'utf8', timeout: 60_000 })
  const used = join(box.root, 'used')
  const found = { status: r.status, said: r.stderr, current: readlinkSync(join(root, 'current')), used: existsSync(used) ? readFileSync(used, 'utf8').trim() : '', isLinked: existsSync(join(root, 'versions', 'dev')) || existsSync(join(box.home, '.local', 'bin', 'dominus')) }
  box.cleanup()
  return found
}

test('a release that can’t read the data of the version in use is switched to by that version, which writes the data back first', () => {
  const { status, said, current, used } = besideNewerData('release', { layout: 99 })
  assert.deepEqual([status, current, used], [0, join('versions', '1.2.3'), 'use 1.2.3'], said)
})

test('when the data can’t be written back the install stops, and the version in use stays', () => {
  const { status, said, current, isLinked } = besideNewerData('release', { layout: 99, use: 'exit 1' })
  assert.deepEqual([status, current, isLinked], [1, join('versions', '9.0.0'), false])
  assert.match(said, /nothing was switched.*dominus use 1\.2\.3/s)
})

test('a checkout too old for the data of the version in use is not switched to, and says to pull', () => {
  const { status, said, current, used, isLinked } = besideNewerData('checkout', { layout: 99 })
  assert.deepEqual([status, current, used, isLinked], [1, join('versions', '9.0.0'), '', false])
  assert.match(said, /git pull/)
})

test('a version that reads the same data is switched to by the installer itself', () => {
  for (const kind of /** @type {const} */ (['release', 'checkout'])) {
    const { status, said, current, used } = besideNewerData(kind, { layout: 1 })
    assert.deepEqual([status, current, used], [0, join('versions', kind === 'release' ? '1.2.3' : 'dev'), ''], said)
  }
})

const LAUNCHER = ['.local', 'share', 'applications', 'dominus.desktop']
const INSTALLED = ['.local', 'share', 'dominus-desktop']

test('the desktop app turned off takes its launcher away when it is ours, and the installed copy too', () => {
  const old = `[Desktop Entry]\nExec="${join(REPO, 'desktop', 'node_modules', 'electron', 'dist', 'electron')}" "${join(REPO, 'desktop')}"\n`
  const elsewhere = '[Desktop Entry]\nExec="/elsewhere/desktop/electron"\n'
  const cases = [
    { launcher: old, kept: false },
    { launcher: elsewhere, kept: true },
    { launcher: home => `[Desktop Entry]\nExec="${join(home, ...INSTALLED, 'dominus-desktop')}"\n`, kept: false },
    { launcher: home => `[Desktop Entry]\nExec="${join(home, '.local', 'bin', 'dominus')}"\n`, kept: false },
  ]
  for (const { launcher, kept } of cases) {
    const { r, box } = install(['--yes'], {
      before: b => {
        b.write(join(b.home, ...LAUNCHER), typeof launcher === 'function' ? launcher(b.home) : launcher)
        b.write(join(b.home, ...INSTALLED, 'versions', '0.1.0-1', 'app', 'package.json'), '{}')
      },
    })
    try {
      assert.equal(r.status, 0, r.stderr + r.stdout)
      assert.equal(existsSync(join(box.home, ...LAUNCHER)), kept, String(launcher))
      assert.ok(!existsSync(join(box.home, ...INSTALLED)), 'the installed copy is removed')
    } finally {
      box.cleanup()
    }
  }
})

function desktopCheckout() {
  const box = sandbox('install')
  const checkout = join(box.root, 'checkout')
  const desktop = join(checkout, 'desktop')
  mkdirSync(join(checkout, '.git'), { recursive: true })
  const electron = box.write(join(desktop, 'node_modules', 'electron', 'dist', 'electron'), '#!/bin/sh\necho "electron $*"\n')
  chmodSync(electron, 0o755)
  box.write(
    join(desktop, 'build.mjs'),
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'\nif (process.env.FAIL_BUILD) { console.error('build broke'); process.exit(1) }\nmkdirSync('dist', { recursive: true })\nwriteFileSync('dist/main.js', '// built\\n')\nappendFileSync(process.env.LOG, 'built\\n')\n",
  )
  box.write(join(checkout, 'theme', 'dominus.svg'), '<svg/>')
  box.write(join(checkout, 'VERSION'), '2.1.0\n')
  const bin = stubs(box, {
    npm: STUBS.npm,
    sudo: ':',
    systemctl: '[ "$1 $2" = "--user show-environment" ] && printf "HOME=/h\\nXDG_DATA_DIRS=/session/share:/usr/share\\n"',
    kbuildsycoca6: 'echo "kbuildsycoca6 dirs=$XDG_DATA_DIRS" >> "$LOG"',
    'dbus-send': ':',
  })
  const log = join(box.root, 'calls.log')
  const run = (step, env = {}, fn = 'install_desktop') =>
    spawnSync('bash', ['-c', `source "$1"; HERE=$2 NODE=$3 KIND=dev; ${fn} "$5"`, 'bash', join(REPO, 'install.sh'), checkout, process.execPath, box.home, step], {
      env: { ...box.env, LOG: log, DOMINUS_SYSTEM_ROOT: join(box.root, 'system'), PATH: `${bin}:/usr/bin:/bin`, ...env },
      encoding: 'utf8',
    })
  const steps = () => readFileSync(log, 'utf8').trim().split('\n').filter(l => l.startsWith('npm ci') || l.startsWith('npm ran') || l === 'built')
  return { box, checkout, desktop, run, steps, log }
}

test('install_desktop in a checkout: npm ci only to install, a build every time, and an app menu entry that runs dominus', () => {
  const { box, desktop, run, steps, log } = desktopCheckout()
  try {
    box.write(join(box.home, ...INSTALLED, 'versions', '0.1.0-1', 'app', 'package.json'), '{}')
    let r = run('install')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(steps(), ['npm ci --no-audit --no-fund', `npm ran in ${desktop}`, 'built'])
    assert.match(r.stdout, /Dominus desktop 2\.1\.0 is in the app menu/)
    const entry = readFileSync(join(box.home, ...LAUNCHER), 'utf8')
    assert.match(entry, new RegExp(`^Exec="${join(box.home, '.local', 'bin', 'dominus')}"$`, 'm'))
    assert.match(entry, /^StartupWMClass=dominus-desktop$/m)
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'dominus.svg')), join(box.home, '.local', 'share', 'dominus', 'current', 'theme', 'dominus.svg'))
    assert.ok(readFileSync(log, 'utf8').includes('kbuildsycoca6 dirs=/session/share:/usr/share\n'), readFileSync(log, 'utf8'))
    assert.ok(!existsSync(join(box.home, ...INSTALLED)), 'the old copy in ~/.local/share/dominus-desktop is removed')

    r = run('build')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(steps().slice(3), ['built'], 'build alone: no npm ci')
  } finally {
    box.cleanup()
  }
})

test('install_electron in a checkout, with the app unticked: desktop/ packages when they changed, no build and no app menu entry', () => {
  const { box, desktop, run, steps, log } = desktopCheckout()
  try {
    box.write(join(desktop, 'package-lock.json'), '{}')
    let r = run('', {}, 'install_electron')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(steps(), ['npm ci --no-audit --no-fund', `npm ran in ${desktop}`])
    assert.ok(!existsSync(join(box.home, ...LAUNCHER)), 'no app menu entry without the app')
    const lock = box.write(join(desktop, 'node_modules', '.package-lock.json'), '{}')
    const later = new Date(Date.now() + 60_000)
    utimesSync(lock, later, later)
    r = run('', {}, 'install_electron')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.equal(steps().length, 2, 'packages current: no npm ci')
    assert.ok(!readFileSync(log, 'utf8').includes('built'))
  } finally {
    box.cleanup()
  }
})

test('install_electron in a release only writes the AppArmor profile, and says so when Electron is missing', () => {
  const { box, checkout, run } = desktopCheckout()
  try {
    let r = run('', {}, 'KIND=release; install_electron')
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /This release has no Electron/)
    const electron = box.write(join(checkout, 'desktop', 'electron', 'electron'), '#!/bin/sh\n')
    chmodSync(electron, 0o755)
    r = run('', {}, 'KIND=release; install_electron')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.ok(!r.stdout.includes('npm ci'), r.stdout)
  } finally {
    box.cleanup()
  }
})

test('a failed build fails with the build error and leaves the app menu alone', () => {
  const { box, run } = desktopCheckout()
  try {
    const r = run('build', { FAIL_BUILD: '1' })
    assert.notEqual(r.status, 0, 'install_desktop went on after a failed build. build_desktop runs inside ||, where set -e is off, so each of its steps must end in || return 1.')
    assert.match(r.stderr, /build broke/)
    assert.ok(!existsSync(join(box.home, ...LAUNCHER)))
  } finally {
    box.cleanup()
  }
})

const electronProfile = (kind, home) =>
  spawnSync('bash', ['-c', 'source "$1"; KIND=$2; electron_profile', 'bash', join(REPO, 'install.sh'), kind], { env: { HOME: home, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
const literally = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const globRegExp = glob => new RegExp(`^${glob.split('*').map(literally).join('[^/]*')}$`)

test('electron_profile names dominus-dev for a checkout’s Electron and dominus for every release’s, so an update needs no sudo', () => {
  const box = sandbox('install')
  try {
    const dev = electronProfile('dev', box.home)
    assert.equal(dev.status, 0, dev.stderr)
    assert.equal(dev.stdout, `dominus-dev ${ELECTRON}\n`)
    const release = electronProfile('release', box.home)
    assert.equal(release.status, 0, release.stderr)
    assert.equal(release.stdout, `dominus ${electronGlob('release').replace(homedir(), box.home)}\n`, 'a release’s profile is a glob over every versions/*, as probe.ts checks it, so an update needs no sudo')
  } finally {
    box.cleanup()
  }
})

test('the Electron appCommand starts, in a checkout and in any release, is the one electron_profile gives an AppArmor profile', () => {
  const box = sandbox('install')
  try {
    const why = 'The Electron that appCommand in backend/release/layout.ts starts has no AppArmor profile from install.sh’s electron_profile. Keep the two paths the same, because on Ubuntu only a profiled Electron can make its sandbox.'
    const [, dev] = electronProfile('dev', box.home).stdout.trim().split(' ')
    assert.equal(dev, appCommand(REPO).cmd, why)
    const [, glob = ''] = electronProfile('release', box.home).stdout.trim().split(' ')
    const version = join(box.home, '.local', 'share', 'dominus', 'versions', '1.4.2')
    assert.match(appCommand(version).cmd, globRegExp(glob), why)
  } finally {
    box.cleanup()
  }
})

test('the installer removes every file the old sandbox left, and leaves a settings file someone added to', () => {
  const box = sandbox('install')
  const at = path => join(box.root, 'system', path)
  const left = () => [BWRAP_SETTINGS, BWRAP_PROFILE, BWRAP_COPY].filter(path => existsSync(at(path)))
  const old = settings => {
    box.write(at(BWRAP_SETTINGS), JSON.stringify(settings))
    box.write(at(BWRAP_PROFILE), 'profile')
    box.write(at(BWRAP_COPY), 'bwrap')
  }
  try {
    const ours = { sandbox: { bwrapPath: BWRAP_COPY } }
    old({ ...ours, permissions: {} })
    const kept = install(['--yes'], { box })
    assert.equal(kept.r.status, 0, kept.r.stderr)
    assert.equal(left().length, 3)
    old(ours)
    const { r, calls } = install(['--yes'], { box })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(left(), [])
    assert.ok(calls.includes(`sudo apparmor_parser -R ${at(BWRAP_PROFILE)}`), calls.join('\n'))
  } finally {
    box.cleanup()
  }
})

test('without a working sudo the old sandbox stays and the rest still installs', () => {
  const box = sandbox('install')
  const settings = join(box.root, 'system', BWRAP_SETTINGS)
  box.write(settings, JSON.stringify({ sandbox: { bwrapPath: BWRAP_COPY } }))
  try {
    const { r } = install(['--yes'], { box, more: { sudo: 'exit 1', 'dpkg-query': 'shift 3; for p in "$@"; do echo "$p installed"; done' } })
    assert.equal(r.status, 0, r.stderr)
    assert.ok(existsSync(settings))
    assert.match(r.stderr, /The old sandbox's files are still there/)
    assert.match(r.stdout, /==> Done/)
  } finally {
    box.cleanup()
  }
})
