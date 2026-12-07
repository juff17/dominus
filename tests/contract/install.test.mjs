// Contract: install.sh runs the walkthrough first and installs only what it
// approved, in order, with one sudo. Every command that would change the
// machine (sudo, apt-get, snap, curl, claude, npm) is a stub that records its
// arguments; dpkg-query and apt-cache are stubs too, so the plan doesn't
// depend on what this machine has. The links go into the sandbox's home.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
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

// `before(box)` runs first, to put things in the way; `env` adds to (or, with
// undefined, takes from) the sandbox's environment.
/**
 * @param {string[]} args
 * @param {{ claude?: boolean, more?: Record<string, string | undefined>, env?: Record<string, string | undefined>, before?: (box: ReturnType<typeof sandbox>) => void, box?: ReturnType<typeof sandbox> }} [options]
 */
function install(args, { claude = true, more = {}, env: extra = {}, before, box = sandbox('install') } = {}) {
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
    assert.ok(!existsSync(join(box.home, '.config', 'ghostty')), 'nothing linked')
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
      'sudo apt-get install -y ghostty tmux jq imagemagick btop',
      'apt-get install -y ghostty tmux jq imagemagick btop',
      `claude plugin marketplace add ${REPO}`,
      'claude plugin install dominus@dominus --scope user',
      'npm ci --omit=dev --no-audit --no-fund',
      'claude plugin install diagram-pane@dominus --scope user',
      ...TOOLKITS,
    ])
    assert.ok(calls.includes(`npm ran in ${join(REPO, 'plugins', 'diagram-pane')} skip=1`), calls.join('\n'))
    const surface = join(box.home, '.config', 'ghostty', 'bin', 'ghostty-surface')
    assert.equal(readlinkSync(surface), join(REPO, 'ghostty', 'bin', 'ghostty-surface'))
    const widget = join(box.home, '.local', 'share', 'plasma', 'plasmoids', 'dev.dotfiles.agents')
    assert.ok(lstatSync(widget).isSymbolicLink(), 'Plasma 6, so the widget is linked')
    assert.match(r.stdout, /Need to get 10 kB of archives/)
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
    assert.ok(existsSync(join(box.home, '.config', 'ghostty', 'config.ghostty')))
  } finally {
    box.cleanup()
  }
})

test('a link into ghostty/ whose file has gone is removed, and ~/.local/share/dominus is this checkout', () => {
  // The backend lived in ghostty/ before 2026-12, linked file by file.
  const old = join('core', 'log.ts')
  assert.ok(!existsSync(join(REPO, 'ghostty', old)), `${old} has moved out`)
  const { r, box } = install(['--links'], {
    before: b => {
      mkdirSync(join(b.home, '.config', 'ghostty', 'core'), { recursive: true })
      symlinkSync(join(REPO, 'ghostty', old), join(b.home, '.config', 'ghostty', old))
    },
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    const linked = tree(join(box.home, '.config', 'ghostty'))
    assert.ok(!linked.includes(old), 'the dangling link is gone')
    assert.ok(linked.includes(join('bin', 'ghostty-surface')))
    assert.equal(readlinkSync(join(box.home, '.local', 'share', 'dominus')), REPO)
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

test('a file in the way goes to the backups in the state folder, outside the checkout', () => {
  const { r, box } = install(['--links'], {
    before: b => b.write(join(b.home, '.config', 'ghostty', 'config.ghostty'), 'mine\n'),
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    const backup = onlyBackup(join(box.state, 'dominus', 'backups'))
    assert.equal(readFileSync(join(backup, 'config.ghostty'), 'utf8'), 'mine\n')
    assert.ok(lstatSync(join(box.home, '.config', 'ghostty', 'config.ghostty')).isSymbolicLink())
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
    env: { DOMINUS_TARGET: target, DOMINUS_ENV_FILE: undefined },
    before: b => b.write(join(target, '.config', 'ghostty', 'config.ghostty'), 'mine\n'),
  })
  try {
    assert.equal(r.status, 0, r.stderr)
    assert.ok(lstatSync(join(target, '.config', 'ghostty', 'config.ghostty')).isSymbolicLink())
    assert.ok(existsSync(join(target, '.config', 'dominus', 'prompts', 'task.md')), 'prompts under the target')
    assert.ok(existsSync(join(target, '.env')), '.env under the target')
    assert.ok(existsSync(join(onlyBackup(join(target, '.local', 'state', 'dominus', 'backups')), 'config.ghostty')))
    for (const real of [join(box.config, 'dominus'), join(box.state, 'dominus'), join(box.home, '.config'), join(box.home, '.local')])
      assert.ok(!existsSync(real), `${real} was written`)
  } finally {
    box.cleanup()
  }
})

test('~/.config/ghostty as one link elsewhere is refused, and nothing is written through it', () => {
  const box = sandbox('install')
  const elsewhere = join(box.root, 'elsewhere')
  try {
    const { r } = install(['--links'], {
      box,
      before: b => {
        mkdirSync(elsewhere)
        mkdirSync(join(b.home, '.config'))
        symlinkSync(elsewhere, join(b.home, '.config', 'ghostty'))
      },
    })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /is a link to .*elsewhere/)
    assert.deepEqual(readdirSync(elsewhere), [])
  } finally {
    box.cleanup()
  }
})

test('~/.config/ghostty as a relative link to this repo’s ghostty/ gives way to a folder of links', () => {
  const box = sandbox('install')
  try {
    const { r } = install(['--links'], {
      box,
      before: b => {
        const config = join(b.home, '.config')
        mkdirSync(config)
        symlinkSync(relative(config, join(REPO, 'ghostty')), join(config, 'ghostty'))
      },
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /unlink {2}~\/\.config\/ghostty \(a link to the whole folder/)
    const dir = join(box.home, '.config', 'ghostty')
    assert.ok(lstatSync(dir).isDirectory() && !lstatSync(dir).isSymbolicLink())
    assert.equal(readlinkSync(join(dir, 'config.ghostty')), join(REPO, 'ghostty', 'config.ghostty'))
    assert.ok(!lstatSync(join(REPO, 'ghostty', 'config.ghostty')).isSymbolicLink(), 'nothing written into the repo')
  } finally {
    box.cleanup()
  }
})

test('~/.config/ghostty as one link into the dotfiles layout gives way to a folder of links', () => {
  const box = sandbox('install')
  try {
    const { r } = install(['--links'], {
      box,
      before: b => {
        mkdirSync(join(b.home, '.config'))
        symlinkSync('/gone/dotfiles/modules/ghostty/home/.config/ghostty', join(b.home, '.config', 'ghostty'))
      },
    })
    assert.equal(r.status, 0, r.stderr)
    const dir = join(box.home, '.config', 'ghostty')
    assert.ok(lstatSync(dir).isDirectory() && !lstatSync(dir).isSymbolicLink())
    assert.equal(readlinkSync(join(dir, 'config.ghostty')), join(REPO, 'ghostty', 'config.ghostty'))
  } finally {
    box.cleanup()
  }
})

test('a folder in ~/.config/ghostty folded into the dotfiles layout gives way to a folder of links', () => {
  const box = sandbox('install')
  const folded = join(box.root, 'dots', 'modules', 'ghostty', 'home', '.config', 'ghostty', 'bin')
  try {
    const { r } = install(['--links'], {
      box,
      before: b => {
        b.write(join(folded, 'ghostty-surface'), 'the dotfiles copy')
        mkdirSync(join(b.home, '.config', 'ghostty'), { recursive: true })
        symlinkSync(folded, join(b.home, '.config', 'ghostty', 'bin'))
      },
    })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /unlink {2}~\/\.config\/ghostty\/bin \(a link to a folder/)
    const bin = join(box.home, '.config', 'ghostty', 'bin')
    assert.ok(lstatSync(bin).isDirectory() && !lstatSync(bin).isSymbolicLink())
    assert.equal(readlinkSync(join(bin, 'ghostty-surface')), join(REPO, 'ghostty', 'bin', 'ghostty-surface'))
    assert.equal(readFileSync(join(folded, 'ghostty-surface'), 'utf8'), 'the dotfiles copy', 'nothing written into the dotfiles')
  } finally {
    box.cleanup()
  }
})

test('a folder in ~/.config/ghostty linked elsewhere is refused, and nothing is written through it', () => {
  const box = sandbox('install')
  const elsewhere = join(box.root, 'elsewhere')
  try {
    const { r } = install(['--links'], {
      box,
      before: b => {
        mkdirSync(elsewhere)
        mkdirSync(join(b.home, '.config', 'ghostty'), { recursive: true })
        symlinkSync(elsewhere, join(b.home, '.config', 'ghostty', 'bin'))
      },
    })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /bin is a link to .*elsewhere/)
    assert.deepEqual(readdirSync(elsewhere), [])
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
