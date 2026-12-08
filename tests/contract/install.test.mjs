// Contract: install.sh runs the walkthrough first and installs only what it
// approved, in order, with one sudo. Every command that would change the
// machine (sudo, apt-get, snap, curl, claude, npm) is a stub that records its
// arguments; dpkg-query and apt-cache are stubs too, so the plan doesn't
// depend on what this machine has. The links go into the sandbox's home.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { REPO, sandbox } from '../harness.mjs'

const STUBS = {
  sudo: '[ "$1" = -v ] || "$@"',
  'apt-get': ':',
  snap: '[ "$1" = list ] && exit 1; :',
  curl: 'echo "echo claude installer ran >> \\"$LOG\\""',
  // Nothing installed; apt knows each package.
  'dpkg-query': ':',
  'apt-cache': 'printf "Package: %s\\nVersion: 1.0\\nInstalled-Size: 100\\nSize: 2000\\n" "$3"',
  claude: 'case "$*" in *"list --json"*) echo "[]" ;; esac',
  plasmashell: 'echo "plasmashell 6.4.0"',
  // diagram-pane's packages: where they go, and that puppeteer's Chrome isn't fetched.
  npm: 'echo "npm ran in $(pwd) skip=$PUPPETEER_SKIP_DOWNLOAD" >> "$LOG"',
}

// Claude Code's installer, as the curl stub hands it to bash: it leaves a
// claude in ~/.local/bin, which isn't on PATH.
const CLAUDE_INSTALLER = `mkdir -p "$HOME/.local/bin"
printf '#!/bin/sh\\necho "claude $*" >> "$LOG"\\ncase "$*" in *"list --json"*) echo "[]" ;; esac\\n' > "$HOME/.local/bin/claude"
chmod +x "$HOME/.local/bin/claude"`

// Each stub records its arguments in $LOG, then runs its body; the folder they're in.
function stubs(box, bodies) {
  const bin = join(box.root, 'stub-bin')
  for (const [name, body] of Object.entries(bodies)) {
    if (body === undefined) continue
    const path = box.write(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "$LOG"\n${body}\n`)
    chmodSync(path, 0o755)
  }
  return bin
}

// The walkthrough's saved answers: the desktop app left out, since building
// it needs this checkout's desktop/node_modules (install_desktop has tests of
// its own, below).
const NO_DESKTOP = { asked: true, desktop: false, widget: null }

// `before(box)` runs first, to put things in the way; `env` adds to (or, with
// undefined, takes from) the sandbox's environment; `answers` are saved
// before (null: none yet).
/**
 * @param {string[]} args
 * @param {{ claude?: boolean, more?: Record<string, string | undefined>, env?: Record<string, string | undefined>, before?: (box: ReturnType<typeof sandbox>) => void, box?: ReturnType<typeof sandbox>, answers?: object | null }} [options]
 */
function install(args, { claude = true, more = {}, env: extra = {}, before, box = sandbox('install'), answers = NO_DESKTOP } = {}) {
  if (answers) box.write(join(box.config, 'dominus', 'install.json'), `${JSON.stringify({ version: 1, ...answers })}\n`)
  const bin = stubs(box, { ...(claude ? STUBS : { ...STUBS, claude: undefined, curl: `cat <<'EOF'\n${CLAUDE_INSTALLER}\nEOF` }), ...more })
  const log = join(box.root, 'calls.log')
  // No real yazi, Claude or apt on the way: the stubs, node, and the system's basics.
  const env = { ...box.env, LOG: log, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ...extra }
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k]
  before?.(box)
  const r = spawnSync('bash', [join(REPO, 'install.sh'), ...args], { env, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] })
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  return { r, calls, box }
}

// The two official plugins the review and test skills call, installed last.
const TOOLKITS = [
  'claude plugin marketplace add anthropics/claude-plugins-official',
  'claude plugin install pr-review-toolkit@claude-plugins-official --scope user',
  'claude plugin install playwright@claude-plugins-official --scope user',
]

// The calls that change the machine; the rest only look.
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
    // The review's colours aside.
    assert.match(r.stdout.replace(/\x1b\[[0-9;]*m/g, ''), /^Desktop app {2}built from desktop\/, installed in ~\/\.local\/share\/dominus-desktop$/m)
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
      'sudo -v',
      'sudo apt-get update',
      'apt-get update',
      'sudo apt-get install -y tmux jq imagemagick',
      'apt-get install -y tmux jq imagemagick',
      `claude plugin marketplace add ${REPO}`,
      'claude plugin install dominus@dominus --scope user',
      'npm ci --omit=dev --no-audit --no-fund',
      'claude plugin install diagram-pane@dominus --scope user',
      ...TOOLKITS,
    ])
    assert.ok(calls.includes(`npm ran in ${join(REPO, 'plugins', 'diagram-pane')} skip=1`), calls.join('\n'))
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'dominus')), REPO)
    assert.ok(!existsSync(join(box.home, '.config', 'ghostty')), 'the Ghostty workspace is not installed from here')
    const widget = join(box.home, '.local', 'share', 'plasma', 'plasmoids', 'dev.dotfiles.agents')
    assert.ok(lstatSync(widget).isSymbolicLink(), 'Plasma 6, so the widget is linked')
    assert.match(r.stdout, /Need to get 6 kB of archives/)
  } finally {
    box.cleanup()
  }
})

test('on a machine without Claude Code, its installer runs first and the plugin uses the claude it left', () => {
  const { r, calls, box } = install(['--yes'], { claude: false })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stdout, /its own installer, from claude\.ai\/install\.sh/)
    const after = changes(calls).slice(changes(calls).indexOf('curl -fsSL https://claude.ai/install.sh'))
    assert.deepEqual(after, [
      'curl -fsSL https://claude.ai/install.sh',
      `claude plugin marketplace add ${REPO}`,
      'claude plugin install dominus@dominus --scope user',
      'npm ci --omit=dev --no-audit --no-fund',
      'claude plugin install diagram-pane@dominus --scope user',
      ...TOOLKITS,
    ])
  } finally {
    box.cleanup()
  }
})

test('the walkthrough’s npm ci keeps the dev tools, since it replaces node_modules whole', () => {
  // ensure_prompts runs only at a terminal, so it's called by itself, in a
  // checkout with no node_modules yet.
  const box = sandbox('install')
  try {
    const bin = stubs(box, { npm: STUBS.npm })
    const log = join(box.root, 'calls.log')
    const checkout = join(box.root, 'checkout')
    mkdirSync(checkout)
    const r = spawnSync('bash', ['-c', 'source "$1"; HERE=$2 NODE=$3; ensure_prompts', 'bash', join(REPO, 'install.sh'), checkout, process.execPath], {
      env: { ...box.env, LOG: log, PATH: `${bin}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['npm ci --no-audit --no-fund', `npm ran in ${checkout} skip=`])
  } finally {
    box.cleanup()
  }
})

test('a plugin installed already is updated, since Claude Code runs a copy made when it was installed', () => {
  const listed = 'case "$*" in "plugin list --json") echo \'[{"id":"dominus@dominus","scope":"user"}]\' ;; *"list --json"*) echo "[]" ;; esac'
  const { r, calls, box } = install(['--yes'], { more: { claude: listed } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    const plugin = changes(calls).filter(c => c.startsWith('claude plugin') && !c.includes('diagram-pane') && !TOOLKITS.includes(c))
    assert.deepEqual(plugin, [`claude plugin marketplace add ${REPO}`, 'claude plugin update dominus@dominus --scope user'])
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
    // diagram-pane's packages are reinstalled (this checkout's are never current in the test), the plugin only updated.
    assert.deepEqual(plugin, [
      `claude plugin marketplace add ${REPO}`,
      'claude plugin update dominus@dominus --scope user',
      'claude plugin update diagram-pane@dominus --scope user',
    ])
  } finally {
    box.cleanup()
  }
})

// Every path under dir, relative to it.
const tree = dir => readdirSync(dir, { recursive: true }).map(String)

test('--links only links: no questions, sudo or installers', () => {
  const { r, calls, box } = install(['--links'])
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(changes(calls), [])
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'dominus')), REPO)
  } finally {
    box.cleanup()
  }
})

test('~/.config/ghostty is left as it is: links into ghostty/ stay, a dangling one too', () => {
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

const PLASMOIDS = ['.local', 'share', 'plasma', 'plasmoids']
// The one timestamped folder under a backups root.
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
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'dominus')), REPO)
  } finally {
    box.cleanup()
  }
})

test('a widget folder of your own goes to the backups, so plasmoids/ never holds two of it', () => {
  const box = sandbox('install')
  try {
    const mine = join(box.home, ...PLASMOIDS, 'dev.dotfiles.agents')
    box.write(join(mine, 'metadata.json'), '{}\n')
    for (let run = 0; run < 2; run++) assert.equal(install(['--links'], { box }).r.status, 0)
    assert.deepEqual(readdirSync(join(box.home, ...PLASMOIDS)), ['dev.dotfiles.agents'])
    assert.ok(lstatSync(mine).isSymbolicLink())
    const backups = join(box.state, 'dominus', 'backups')
    const kept = readdirSync(backups).map(stamp => join(backups, stamp, 'plasmoids', 'dev.dotfiles.agents', 'metadata.json'))
    assert.deepEqual(kept.filter(f => existsSync(f)).length, 1)
  } finally {
    box.cleanup()
  }
})

test('a dry run (DOMINUS_TARGET with --links) writes only under the target', () => {
  const box = sandbox('install')
  const target = join(box.root, 'target')
  // The repo's own .env stands in when DOMINUS_ENV_FILE isn't set, so it's unset here.
  const { r } = install(['--links'], {
    box,
    answers: null,
    env: { DOMINUS_TARGET: target, DOMINUS_ENV_FILE: undefined },
    before: b => b.write(join(target, '.local', 'share', 'dominus', 'note'), 'mine\n'),
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readlinkSync(join(target, '.local', 'share', 'dominus')), REPO)
    assert.ok(existsSync(join(target, '.config', 'dominus', 'prompts', 'task.md')), 'prompts under the target')
    assert.ok(existsSync(join(target, '.env')), '.env under the target')
    assert.ok(existsSync(join(onlyBackup(join(target, '.local', 'state', 'dominus', 'backups')), 'dominus', 'note')))
    for (const real of [join(box.config, 'dominus'), join(box.state, 'dominus'), join(box.home, '.config'), join(box.home, '.local')])
      assert.ok(!existsSync(real), `${real} was written`)
  } finally {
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

test('--help prints the whole header, down to its last override', () => {
  const r = spawnSync('bash', [join(REPO, 'install.sh'), '--help'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /^dominus installer\./)
  assert.match(r.stdout, /DOMINUS_BACKUP=/)
  assert.doesNotMatch(r.stdout, /set -euo pipefail|^#/m)
})

test('a dominus marketplace from another checkout is said, and re-read rather than added again', () => {
  const listed = `case "$*" in "plugin marketplace list --json") echo '[{"name":"dominus","installLocation":"/elsewhere/dominus"},{"name":"claude-plugins-official"}]' ;; *"list --json"*) echo "[]" ;; esac`
  const { r, calls, box } = install(['--yes'], { more: { claude: listed } })
  try {
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.match(r.stderr, /marketplace is \/elsewhere\/dominus, not this checkout/)
    const market = calls.filter(c => c.startsWith('claude plugin marketplace') && !c.includes('list'))
    assert.deepEqual(market, ['claude plugin marketplace update dominus'], 'neither marketplace is added again')
  } finally {
    box.cleanup()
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

// A checkout whose desktop/ builds (build.mjs leaves a mark, or fails when
// $FAIL_BUILD is set) and packs (the npm stub packs package.json and dist/ as
// npm pack would, or fails when $FAIL_PACK is set), with Electron's binary in place so nothing is fetched.
// AppArmor's steps go to the sudo stub. run(step, version) sets package.json's
// version, then calls install_desktop by itself.
function desktopCheckout() {
  const box = sandbox('install')
  const checkout = join(box.root, 'checkout')
  const desktop = join(checkout, 'desktop')
  const electron = box.write(join(desktop, 'node_modules', 'electron', 'dist', 'electron'), '#!/bin/sh\necho "electron $*"\n')
  chmodSync(electron, 0o755)
  box.write(join(desktop, 'node_modules', 'electron', 'dist', 'version'), '45.5.0')
  box.write(
    join(desktop, 'build.mjs'),
    "import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'\nif (process.env.FAIL_BUILD) { console.error('build broke'); process.exit(1) }\nmkdirSync('dist', { recursive: true })\nwriteFileSync('dist/main.js', '// built\\n')\nappendFileSync(process.env.LOG, 'built\\n')\n",
  )
  box.write(join(checkout, 'theme', 'dominus.svg'), '<svg/>')
  const pack = '[ "$1" = pack ] && { [ -n "$FAIL_PACK" ] && exit 1; t=$(mktemp -d); mkdir "$t/package"; cp -r package.json dist "$t/package/"; for d; do :; done; tar -czf "$d/dominus-desktop.tgz" -C "$t" package; }; :'
  const bin = stubs(box, {
    npm: `${STUBS.npm}\n${pack}`,
    sudo: ':',
    // The session's data dirs differ from this shell's, as a terminal's can (Nix).
    systemctl: '[ "$1 $2" = "--user show-environment" ] && printf "HOME=/h\\nXDG_DATA_DIRS=/session/share:/usr/share\\n"',
    kbuildsycoca6: 'echo "kbuildsycoca6 dirs=$XDG_DATA_DIRS" >> "$LOG"',
    'dbus-send': ':',
  })
  const log = join(box.root, 'calls.log')
  const run = (step, version, env = {}) => {
    box.write(join(desktop, 'package.json'), `${JSON.stringify({ name: 'dominus-desktop', version, main: 'dist/main.js', files: ['dist'] })}\n`)
    return spawnSync('bash', ['-c', 'source "$1"; HERE=$2 NODE=$3 DEST=$4 ENV_DEST=$2/.env; install_desktop "$5"', 'bash', join(REPO, 'install.sh'), checkout, process.execPath, box.home, step], {
      env: { ...box.env, LOG: log, PATH: `${bin}:/usr/bin:/bin`, ...env },
      encoding: 'utf8',
    })
  }
  const steps = () => readFileSync(log, 'utf8').trim().split('\n').filter(l => l.startsWith('npm ci') || l.startsWith('npm ran') || l === 'built')
  const root = join(box.home, ...INSTALLED)
  const current = () => realpathSync(join(root, 'current'))
  return { box, checkout, desktop, run, steps, root, current, log }
}

test('install_desktop runs npm ci only to install, builds every time, and installs a copy the app menu starts', () => {
  const { box, checkout, desktop, run, steps, root, current, log } = desktopCheckout()
  try {
    let r = run('install', '0.1.0')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(steps(), ['npm ci --no-audit --no-fund', `npm ran in ${desktop} skip=`, 'built', `npm ran in ${desktop} skip=`])
    assert.match(r.stdout, /Dominus desktop 0\.1\.0 is in the app menu/)
    const runner = join(root, 'dominus-desktop')
    assert.match(readFileSync(join(box.home, ...LAUNCHER), 'utf8'), new RegExp(`^Exec="${runner}"$`, 'm'))
    assert.match(readFileSync(join(box.home, ...LAUNCHER), 'utf8'), /^StartupWMClass=dominus-desktop$/m)
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'dominus.svg')), join(checkout, 'theme', 'dominus.svg'))
    // The app menu's launcher cache is rebuilt, the one for the session's data dirs.
    assert.ok(readFileSync(log, 'utf8').includes('kbuildsycoca6 dirs=/session/share:/usr/share\n'), readFileSync(log, 'utf8'))
    // The copy holds the packed app and Electron, outside the checkout.
    const first = current()
    assert.ok(first.startsWith(join(root, 'versions', '0.1.0-')), first)
    assert.equal(readFileSync(join(first, 'app', 'dist', 'main.js'), 'utf8'), '// built\n')
    assert.equal(JSON.parse(readFileSync(join(first, 'app', 'package.json'), 'utf8')).version, '0.1.0')
    // The launcher's script starts that version by its real folder, with this checkout for dominusd.
    const started = spawnSync(runner, ['--x'], { env: { ...box.env, PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
    assert.equal(started.stdout, `electron ${join(first, 'app')} --x\n`, started.stderr)
    assert.match(readFileSync(runner, 'utf8'), new RegExp(`DOMINUS_REPO="\\$\\{DOMINUS_REPO:-${checkout}\\}"`))
    // Editing the checkout changes nothing installed.
    box.write(join(desktop, 'dist', 'main.js'), '// edited\n')
    assert.equal(readFileSync(join(current(), 'app', 'dist', 'main.js'), 'utf8'), '// built\n')

    r = run('build', '0.2.0')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(steps().slice(4), ['built', `npm ran in ${desktop} skip=`], 'build alone: no npm ci')
    assert.match(r.stdout, /Dominus desktop 0\.1\.0 -> 0\.2\.0/)
    const second = current()
    assert.ok(second.startsWith(join(root, 'versions', '0.2.0-')), second)
    // The same Electron is linked, not copied; the version replaced stays for a window still open on it.
    assert.equal(statSync(join(second, 'electron', 'electron')).ino, statSync(join(first, 'electron', 'electron')).ino)
    assert.ok(existsSync(first), 'the replaced version stays')

    r = run('build', '0.3.0')
    assert.equal(r.status, 0, r.stderr + r.stdout)
    assert.deepEqual(readdirSync(join(root, 'versions')).map(v => v.replace(/-.*/, '')).sort(), ['0.2.0', '0.3.0'], 'older ones go')
  } finally {
    box.cleanup()
  }
})

test('a failed build leaves the installed version in place and fails with the build error', () => {
  const { box, run, root, current } = desktopCheckout()
  try {
    assert.equal(run('install', '0.1.0').status, 0)
    const before = current()
    const r = run('build', '0.2.0', { FAIL_BUILD: '1' })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /build broke/)
    assert.equal(current(), before)
    assert.deepEqual(readdirSync(join(root, 'versions')), [before.split('/').pop()])
  } finally {
    box.cleanup()
  }
})

test('a failed pack leaves the installed version in place and nothing half made', () => {
  const { box, run, root, current } = desktopCheckout()
  try {
    assert.equal(run('install', '0.1.0').status, 0)
    const before = current()
    const r = run('build', '0.2.0', { FAIL_PACK: '1' })
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /the version in use \(0\.1\.0\) is left as it was/)
    assert.equal(current(), before)
    assert.deepEqual(readdirSync(join(root, 'versions')), [before.split('/').pop()])
  } finally {
    box.cleanup()
  }
})
