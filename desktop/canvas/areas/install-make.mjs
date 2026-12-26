import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DIST, OUT, REPO } from '../paths.mjs'

const W = join(OUT, 'install-work')
rmSync(join(W, 'app'), { recursive: true, force: true })
for (const part of ['VERSION', '.env.example', 'package.json', 'backend', 'install', 'plugins', 'theme']) cpSync(join(REPO, part), join(W, 'app', part), { recursive: true })
symlinkSync(join(REPO, 'node_modules'), join(W, 'app/node_modules'))
mkdirSync(join(W, 'app/desktop/electron'), { recursive: true })
writeFileSync(join(W, 'app/desktop/electron/electron'), '', { mode: 0o755 })
for (const dir of ['bin', 'home', 'tmp']) mkdirSync(join(W, dir), { recursive: true })
const COLS = 156, ROWS = 64, NODE = process.execPath
const only = process.argv[2]
const BASE = { apt: ['bubblewrap', 'socat', 'tmux', 'jq', 'imagemagick', 'libsecret-tools'], installed: ['jq'], plugins: [], gh: 'in', glab: 'out', claude: true }
const INFO = { tmux: ['3.4-1ubuntu0.1', 480_214, 1136], jq: ['1.7.1-3ubuntu0.24.04.1', 65_700, 119], imagemagick: ['8:6.9.12.98+dfsg1-5.2build2', 13_700, 45], 'libsecret-tools': ['0.21.4-1build3', 11_900, 46], bubblewrap: ['0.9.0-1ubuntu0.1', 49_500, 132], socat: ['1.8.0.0-4build3', 374_000, 1705] }

function stubs(name, o) {
  const bin = join(W, 'bin', name)
  rmSync(bin, { recursive: true, force: true })
  mkdirSync(bin, { recursive: true })
  const put = (cmd, body) => { writeFileSync(join(bin, cmd), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, cmd), 0o755) }
  symlinkSync('/bin/sh', join(bin, 'sh'))
  copyFileSync('/bin/dash', join(bin, 'konsole'))
  chmodSync(join(bin, 'konsole'), 0o755)
  for (const c of ['code', 'cursor', 'nvim', 'kitty', ...(o.noGhostty ? [] : ['ghostty'])]) put(c, 'exit 0')
  if (o.apt) {
    put('apt-get', 'exit 0')
    put('dpkg-query', o.installed.map(p => `echo '${p} installed'`).join('\n') || 'exit 1')
    put('apt-cache', `case "$4$3" in\n${o.apt.map(p => `*${p}*) printf 'Package: ${p}\\nVersion: ${INFO[p][0]}\\nInstalled-Size: ${INFO[p][2]}\\nSize: ${INFO[p][1]}\\n';;`).join('\n')}\n*) exit 1;;\nesac`)
  }
  if (o.claude) put('claude', `echo '${JSON.stringify(o.plugins.map(id => ({ id, scope: 'user' })))}'`)
  for (const cli of ['gh', 'glab']) if (o[cli]) put(cli, o[cli] === 'in' ? 'exit 0' : 'exit 1')
  return bin
}

const tmux = (...a) => execFileSync('tmux', ['-S', 's', '-f', '/dev/null', ...a], { cwd: W, encoding: 'utf8' })
const tidy = s => s.replace(/\.env\.[0-9a-f]{16}\.tmp/g, '.env.5c1e9a7b3d20f468.tmp').replaceAll(W, '@W').replace(/@W\/bin\/[\w-]+/g, '/usr/bin').replace(/@W\/home\/[\w-]+/g, '/home/dev').replace(/@W\/app/g, '/home/dev/projects/dominus')
const sleep = ms => new Promise(r => setTimeout(r, ms))
const screens = {}
function wrapped(line) {
  const rows = ['']
  let n = 0
  for (const part of line.split(/(\x1b\[[\d;:]*m)/)) {
    if (part.startsWith('\x1b')) { rows[rows.length - 1] += part; continue }
    for (const c of part) {
      if (n === COLS) { rows.push(''); n = 0 }
      rows[rows.length - 1] += c
      n++
    }
  }
  return rows
}

async function flow(name, o, steps) {
  if (only && !name.includes(only)) return
  const s = { ...BASE, ...o }
  const bin = stubs(name, s), home = join(W, 'home', name)
  rmSync(home, { recursive: true, force: true })
  mkdirSync(home, { recursive: true })
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_STATE_HOME: join(home, '.local/state'), XDG_RUNTIME_DIR: join(W, 'tmp'), TMPDIR: join(W, 'tmp'), PATH: bin, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'C.UTF-8', DISPLAY: ':0', ENV_DEST: s.kind === 'dev' ? join(W, 'app/.env') : join(home, '.config/dominus/.env'), DOMINUS_KEYRING: 'off', ...(s.readOnly ? { ENV_DEST: join(home, s.readOnly, '.env') } : {}), NODE_OPTIONS: `--import ${join(import.meta.dirname, 'install-fakes.mjs')}`, NO_UPDATE_NOTIFIER: '1', ...s.env }
  for (const [f, text] of Object.entries(s.files ?? {})) { mkdirSync(join(home, f, '..'), { recursive: true }); writeFileSync(join(home, f), text) }
  if (s.readOnly) mkdirSync(join(home, s.readOnly), { recursive: true, mode: 0o555 })
  const argv = ['env', '-i', ...Object.entries(env).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`), join(bin, 'konsole'), '-c', `trap : INT; ${NODE} ${join(W, 'app/install/walkthrough/main.ts')} --plan ${join(W, 'tmp', name)} --kind ${s.kind ?? 'release'} ${(s.flags ?? []).join(' ')}${s.isPiped ? ' | /bin/cat' : ''}; /bin/sleep 60`]
  tmux('new-session', '-d', '-s', name, '-x', String(COLS), '-y', String(ROWS), ...argv)
  tmux('set', '-g', 'status', 'off')
  try {
    for (const [wait, shot, ...keys] of steps) {
      let text = ''
      for (let i = 0; ; i++) {
        text = tmux('capture-pane', '-p', '-t', name)
        if (text.replace(/\s+/g, ' ').replaceAll('’', "'").includes(wait)) break
        if (i > 150) throw new Error(`${name}: never saw "${wait}" in\n${text}`)
        await sleep(60)
      }
      if (shot) {
        await sleep(120)
        const [x, y, flag] = tmux('display', '-p', '-t', name, '#{cursor_x} #{cursor_y} #{cursor_flag}').trim().split(' ').map(Number)
        const grid = tmux('capture-pane', '-p', '-t', name).replace(/\s+$/, '').split('\n').length
        const lines = tidy(tmux('capture-pane', '-e', '-J', '-p', '-t', name)).replace(/\s+$/, '').split('\n').flatMap(l => wrapped(l.trimEnd()))
        screens[shot] = { lines, cursor: flag && !s.isDone ? [x, y - grid + lines.length] : null }
      }
      for (const k of keys) k.startsWith('^') ? tmux('send-keys', '-t', name, k.slice(1)) : tmux('send-keys', '-t', name, '-l', k)
    }
  } finally {
    try { tmux('kill-session', '-t', name) } catch (err) { console.log(`${name}: the session ended by itself: ${err.message.split('\n')[0]}`) }
  }
}

const ENTER = '^Enter', CLEAR = '^C-u'
const past = [['Install the desktop app?', null, ENTER], ['Editor that the desktop app opens', null, ENTER], ['Terminal that Show in', null, ENTER], ['Carry on by themselves', null, ENTER], ['Default folder for new agents', null, ENTER], ['Do you use GitHub or GitLab?', null, ENTER]]
const noJira = [['Run the agents the hub starts', null, ENTER], ['Set up Jira for Tickets now?', null, 'n', ENTER]]
const jiraTyped = [['Set up Jira for Tickets now?', null, ENTER], ['Jira site', null, 'acme.atlassian.net', ENTER], ['Email of the Atlassian account', null, 'dev@acme.dev', ENTER], ['Token kind', null, ENTER]]

const READY = { installed: ['tmux', 'jq', 'imagemagick', 'libsecret-tools'], plugins: ['dominus@dominus', 'diagram-pane@dominus', 'pr-review-toolkit@claude-plugins-official', 'playwright@claude-plugins-official'], env: { FAKE_APPARMOR: '0' } }
const LAUNCHER = name => ({ '.local/share/applications/dominus.desktop': `Exec="${join(W, 'home', name, '.local/bin/dominus')}"\n` })
tmux('new-session', '-d', '-s', 'hold', 'sleep 600')
tmux('set', '-wg', 'remain-on-exit', 'on')
const failed = []
try {
  const all = await Promise.allSettled([
    flow('walk', { env: { FAKE_JIRA: 'no' } }, [
      ['Install the desktop app?', 'Desktop', ENTER],
      ['Editor that the desktop app opens', 'Editor', '^Up', ENTER],
      ["The editor's command", null, 'helix', ENTER],
      ["isn't on PATH", 'Editor-Refused', CLEAR],
      ["The editor's command", null, 'kitty -e nvim', ENTER],
      ['Terminal that Show in', 'Terminal', '^Down', '^Down', ENTER],
      ['Path to the terminal', null, '/usr/bin/konsol', ENTER],
      ["doesn't exist", 'Terminal-Refused', CLEAR, '/usr/bin/konsole', ENTER],
      ['Arguments before the command', 'Terminal-Args', ENTER],
      ['Carry on by themselves', 'Restart', 'y', ENTER],
      ['Default folder for new agents', 'Folder', CLEAR, 'projects', ENTER],
      ['A folder from /', 'Folder-Refused', CLEAR, '~/projects', ENTER],
      ['Do you use GitHub or GitLab?', 'Forges', '^Down', '^Down', ENTER],
      ['Run the agents the hub starts', 'Sandbox', 'y', ENTER],
      ['Set up Jira for Tickets now?', 'Jira', ENTER],
      ['Jira site', 'Jira-Site', ENTER],
      ['Your site, like', null, 'acme.atlassian.net', ENTER],
      ['Email of the Atlassian account', null, 'dev@acme.dev', ENTER],
      ['Token kind', 'Jira-Kind', ENTER],
      ['API token', null, ENTER],
      ['The token is needed', 'Jira-Token-Needed', 'paste-your-own-token-here', ENTER],
      ['What now?', 'Jira-Refused', '^Down', ENTER],
      ['Install these?', null],
    ]),
    flow('slow', { env: { FAKE_JIRA: 'slow' } }, [...past, ['Run the agents the hub starts', null, ENTER], ...jiraTyped, ['API token', null, 'paste-your-own-token-here', ENTER], ['Asking Jira who you are', 'Jira-Asking']]),
    flow('full', { env: {} }, [...past.slice(0, 5), ['Do you use GitHub or GitLab?', null, '^Down', '^Down', ENTER], ['Run the agents the hub starts', null, 'y', ENTER], ...jiraTyped, ['API token', null, 'paste-your-own-token-here', ENTER], ['Install these?', 'Review', 'n', ENTER], ['Nothing installed or saved', 'Declined']]),
    flow('yes', { installed: ['jq', 'tmux', 'imagemagick'], isDone: true }, [...past, ['Run the agents the hub starts', null, ENTER], ...jiraTyped, ['API token', null, 'paste-your-own-token-here', ENTER], ['Install these?', null, ENTER], ['Jira login saved', 'Approved']]),
    flow('nodesk', {}, [['Install the desktop app?', null, 'n', ENTER], ['page 2 of 6', 'NoDesktop']]),
    flow('noterm', { env: { DISPLAY: null } }, [...past.slice(0, 2), ['Terminal that Show in', 'Terminal-NotFound']]),
    flow('set', { flags: ['--reconfigure'], files: { '.config/dominus/.env': 'JIRA_SITE=https://acme.atlassian.net\nJIRA_EMAIL=dev@acme.dev\nJIRA_API_TOKEN=paste-your-own-token-here\n' } }, [...past, ['Run the agents the hub starts', null, ENTER], ['Jira is set up for', 'Jira-Set']]),
    flow('dev', { kind: 'dev' }, [...past, ...noJira, ['Install these?', 'Review-Checkout']]),
    flow('hand', { apt: null, installed: [], claude: false, gh: null, glab: null, env: { GH_TOKEN: 'fake' } }, [...past, ...noJira, ['Install these?', 'Review-ByHand']]),
    flow('nothing', { installed: ['tmux', 'jq', 'imagemagick', 'libsecret-tools'], plugins: ['dominus@dominus', 'diagram-pane@dominus', 'pr-review-toolkit@claude-plugins-official', 'playwright@claude-plugins-official'], isReady: true, isDone: true, env: { FAKE_APPARMOR: '0' }, files: { '.local/share/applications/dominus.desktop': `Exec="${join(W, 'home/nothing/.local/bin/dominus')}"\n` } }, [...past, ...noJira, ["These don't stop the install", 'Review-Nothing']]),
    flow('refusals', {}, [
      ['Install the desktop app?', null, ENTER],
      ['Editor that the desktop app opens', null, '^Up', ENTER],
      ["The editor's command", null, ENTER],
      ['No command is set', 'Editor-Empty', '/opt/hx/bin/hx', ENTER],
      ["hx doesn't exist", 'Editor-Missing', CLEAR, 'nvim', ENTER],
      ['Terminal that Show in', null, '^Up', ENTER],
      ['Path to the terminal', null, 'konsole', ENTER],
      ['A path from /', 'Terminal-NotPath', CLEAR, '/usr/bin', ENTER],
      ["isn't a program", 'Terminal-NotProgram', CLEAR, '/etc/hostname', ENTER],
      ["isn't executable", 'Terminal-NotExecutable', CLEAR, '/usr/bin/konsole', ENTER],
      ['Arguments before the command', null, ENTER],
      ...past.slice(3),
      ['Run the agents the hub starts', null, ENTER],
      ['Set up Jira for Tickets now?', null, ENTER],
      ['Jira site', null, ENTER],
      ['Your site, like', 'Jira-Site-Needed', 'acme.atlassian.net', ENTER],
      ['Email of the Atlassian account', null, ENTER],
      ['The email is needed', 'Jira-Email-Needed'],
    ]),
    flow('noghost', { noGhostty: true }, [...past.slice(0, 2), ['Terminal that Show in', 'Terminal-NoGhostty']]),
    flow('jiraenv', { env: { JIRA_SITE: 'https://acme.atlassian.net', JIRA_EMAIL: 'dev@acme.dev' } }, [...past, ['Run the agents the hub starts', null, ENTER], ['Set up Jira for Tickets now?', 'Jira-Env']]),
    flow('jiraonly', { ...READY, files: LAUNCHER('jiraonly') }, [...past, ['Run the agents the hub starts', null, ENTER], ...jiraTyped, ['API token', null, 'paste-your-own-token-here', ENTER], ['Save the Jira login?', 'Review-JiraOnly']]),
    flow('reviewnodesk', {}, [['Install the desktop app?', null, 'n', ENTER], ...past.slice(3), ...noJira, ['Install these?', 'Review-NoDesktop']]),
    flow('lists', { apt: [], env: { FAKE_APT_LISTS: 'empty' } }, [...past, ...noJira, ['Install these?', 'Review-NoLists']]),
    flow('nopackage', { apt: ['tmux', 'imagemagick'] }, [...past, ...noJira, ['Install these?', 'Review-NoPackage']]),
    flow('loggedout', { gh: 'out' }, [...past, ...noJira, ['Install these?', 'Review-LoggedOut']]),
    flow('stopreview', { isDone: true, installed: ['tmux', 'jq', 'imagemagick'] }, [...past, ...noJira, ['Install these?', null, '^C-c'], ['comes back to the review', 'Stopped-Review']]),
    flow('piped', { isDone: true, isPiped: true, installed: ['tmux', 'jq', 'imagemagick'] }, [['or pass --yes', 'NoTerminal']]),
    flow('notsaved', { isDone: true, readOnly: 'keys', installed: ['tmux', 'jq', 'imagemagick'] }, [...past, ['Run the agents the hub starts', null, ENTER], ...jiraTyped, ['API token', null, 'paste-your-own-token-here', ENTER], ['Install these?', null, ENTER], ['Jira login not saved', 'Failed-Jira']]),
    flow('stop', { isDone: true }, [...past.slice(0, 3), ['Carry on by themselves', null, '^C-c'], ['nothing saved', 'Stopped']]),
  ])
  failed.push(...all.filter(r => r.status === 'rejected').map(r => r.reason.message))
} finally {
  tmux('kill-server')
}
const VERSION = readFileSync(join(REPO, 'VERSION'), 'utf8').trim()
const said = (id, lines, cursor = null) => { screens[id] = { lines: lines.flatMap(wrapped), cursor } }
const atEnd = (id, lines) => said(id, lines, [lines.at(-1).length, lines.flatMap(wrapped).length - 1])
const approved = (screens.Approved?.lines ?? []).slice(-2)
delete screens.Approved
const apt = ['\x1b[0m[sudo] password for dev: ', '==> apt: libsecret-tools', 'Reading package lists... Done', 'Building dependency tree... Done', 'The following NEW packages will be installed:', '  libsecret-tools', 'Setting up libsecret-tools (0.21.4-1build3) ...']
const links = ['==> [dominus] release install -> /home/dev/.local/share/dominus', `  link    ~/.local/share/dominus/current -> versions/${VERSION}`, '  link    ~/.local/bin/dominus']
const plugins = ['dominus@dominus', 'diagram-pane@dominus', 'pr-review-toolkit@claude-plugins-official'].map(p => `==> Claude Code plugin ${p}`)
const desktop = ['==> [electron] AppArmor profile so Electron can sandbox itself: /etc/apparmor.d/dominus (sudo)', `==> Done: Dominus desktop ${VERSION} is in the app menu (/home/dev/.local/share/applications/dominus.desktop); dominus opens it, dominus restart restarts it`]
const done = ['==> Done', "    The review above shows each GitHub or GitLab login it checked, and the command for any that's missing.", "    Tickets' Jira login is in Settings › Jira (or ./install.sh --reconfigure). README.md › Tokens has the details."]
const playwright = '==> Claude Code plugin playwright@claude-plugins-official'
atEnd('Running', [...approved, ...apt, ...links, ...plugins.slice(0, 2)])
said('Done', [...approved, ...apt, ...links, ...plugins, playwright, ...desktop, ...done, "==> ~/.local/bin isn't on your PATH yet, so this terminal can't find dominus or claude", '    Add it to ~/.bashrc with:', `      echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc && source ~/.bashrc`])
said('Failed-Plugin', [...approved, ...apt, ...links, ...plugins, playwright, "    couldn't install playwright@claude-plugins-official: run claude plugin install playwright@claude-plugins-official --scope user", ...desktop, ...done])
said('Failed-Sudo', [...approved, '\x1b[0m[sudo] password for dev: ', 'Sorry, try again.', '[sudo] password for dev: ', 'Sorry, try again.', '[sudo] password for dev: ', 'sudo: 3 incorrect password attempts'])
said('Failed-Node', ["install.sh (the hub runs on it) needs Node.js 24.15 or later, built with TypeScript support; /usr/bin/node (v22.22.0) was built without TypeScript support, as Ubuntu's nodejs package is. Install one with fnm (fnm install 24) or from nodejs.org."])
said('Get', ['==> Finding the newest Dominus release', `==> Downloading Dominus ${VERSION}`, `${'#'.repeat(66).padEnd(147)} 44.9%`])
said('Get-Failed', ['==> Finding the newest Dominus release', `==> Downloading Dominus ${VERSION}`, `${'#'.repeat(147)} 100.0%`, '/home/dev/.local/share/dominus/versions/.get-4kQ2xZ/dominus.tar.gz: FAILED', 'sha256sum: WARNING: 1 computed checksum did NOT match', "dominus install: the download doesn't match its sha256: nothing was installed"])
const ROOT = '/home/dev/.local/share/dominus'
const LATEST = 'https://github.com/acme/dominus/releases/latest/download/latest.json'
const TARBALL = `https://github.com/acme/dominus/releases/download/v${VERSION}/dominus-${VERSION}.tar.gz`
const finding = '==> Finding the newest Dominus release', loading = `==> Downloading Dominus ${VERSION}`, bar = `${'#'.repeat(147)} 100.0%`
said('Get-Done', [finding, loading, bar, `==> Dominus ${VERSION} is in ${ROOT}/versions/${VERSION}; setting it up`])
said('Get-NoTool', ['dominus install: needs curl'])
said('Get-System', ['dominus install: Dominus releases are for Linux on x86-64 (this is Linux aarch64)'])
said('Get-Offline', [finding, 'curl: (6) Could not resolve host: github.com', `dominus install: couldn't read ${LATEST}`])
said('Get-NotRelease', [finding, `dominus install: ${LATEST} isn't a release description`])
said('Get-Checkout', [finding, `dominus install: ${ROOT} links to a checkout: run ./install.sh there once, which turns it into a folder of versions, then this again`])
said('Get-Stopped', [finding, loading, 'curl: (22) The requested URL returned error: 503', `dominus install: couldn't download ${TARBALL}`])
said('Get-WrongVersion', [finding, loading, bar, `dominus install: the download says it's 0.2.9, not ${VERSION}`])
const node = why => `install.sh (the hub runs on it) needs Node.js 24.15 or later, built with TypeScript support${why}. Install one with fnm (fnm install 24) or from nodejs.org.`
said('Node-None', [node('')])
said('Node-Old', [node('; /usr/local/bin/node is v22.19.0, older than 24.15')])
said('Node-Broken', [node('; /usr/local/bin/node did not run')])
const yes = `${approved[0]}\x1b[0m`
const devLinks = ['==> [dominus] dev install -> /home/dev/.local/share/dominus', '  link    ~/.local/share/dominus/versions/dev (this checkout)', '  link    ~/.local/share/dominus/current -> versions/dev', '  link    ~/.local/bin/dominus', '  copied  .env from .env.example: set Jira for Tickets in Settings › Jira']
atEnd('Running-Checkout', [yes, ...devLinks, '==> Claude Code plugin dominus@dominus', "==> diagram-pane's npm packages (npm ci)", '==> Claude Code plugin diagram-pane@dominus', '==> [desktop] npm ci', '==> [desktop] build', "==> [electron] fetching Electron's binary"])
said('Prompts', ["==> Installing the walkthrough's prompts and the speech engine (npm ci)"], [0, 1])
const COPY = '/usr/local/libexec/dominus/bwrap', SETTINGS = '/etc/claude-code/managed-settings.d/dominus.json'
atEnd('Running-Sandbox', [yes, '[sudo] password for dev: ', '==> apt: bubblewrap socat', 'Reading package lists... Done', 'Setting up bubblewrap (0.9.0-1ubuntu0.1) ...', 'Setting up socat (1.8.0.0-4build3) ...', `==> [sandbox] bwrap copy with its own AppArmor profile: ${COPY} (sudo)`, `==> [sandbox] Claude Code managed setting sandbox.bwrapPath: ${SETTINGS} (sudo)`])
atEnd('Running-Claude', [yes, '==> Claude Code'])
atEnd('Running-Update', [yes, '==> [dominus] release install -> /home/dev/.local/share/dominus', `  link    ~/.local/share/dominus/current -> versions/${VERSION}`, '  link    ~/.local/bin/dominus', '  stopped dominusd (41822): the next client starts the new one', '==> Claude Code plugin dominus@dominus (update)', '==> Claude Code plugin diagram-pane@dominus (update)'])
atEnd('Running-Moved', [yes, ...links, "==> Claude Code's dominus marketplace: /home/dev/projects/dominus -> /home/dev/.local/share/dominus/current, so dominus update and dominus use move it too", '==> Claude Code plugin dominus@dominus'])
atEnd('Running-Backup', [yes, links[0], '  backup  ~/.local/share/dominus -> ~/.local/state/dominus/backups/20261219150400/dominus', ...links.slice(1), '  removed 2 blank prompts/*.md from ~/.config/dominus/prompts: Settings edits your instructions', '==> Claude Code plugin dominus@dominus'])
said('Done-OnPath', [yes, ...links, ...plugins, playwright, ...desktop, ...done])
said('Done-Profile', [yes, ...links, ...plugins, playwright, ...desktop, ...done, "==> ~/.local/bin isn't on your PATH yet, so this terminal can't find dominus or claude", '    Your next login adds it. For this terminal, run:', '      export PATH="$HOME/.local/bin:$PATH"'])
said('Done-NoDesktop', [yes, ...links, '  unlink  ~/.local/share/applications/dominus.desktop (the desktop app is turned off)', ...done])
said('Failed-Apt', [yes, '[sudo] password for dev: ', '==> apt: libsecret-tools', "E: The repository 'https://packages.acme.dev/apt noble Release' does not have a Release file.", 'apt-get update failed (a broken source?): installing from the lists apt has', 'E: Unable to locate package libsecret-tools'])
atEnd('Failed-Sandbox', [yes, `==> [sandbox] bwrap copy with its own AppArmor profile: ${COPY} (sudo)`, `==> [sandbox] Claude Code managed setting sandbox.bwrapPath: ${SETTINGS} (sudo)`, "The sandbox's bwrap copy still can't make the user namespace Claude Code's sandbox needs", "Sandboxed agents can't run commands without it: run ./install.sh again where sudo works, or turn on Settings › General › Allow local sockets", ...links])
said('Failed-Profile', [yes, ...links, ...plugins, playwright, desktop[0], 'sudo: 3 incorrect password attempts', "Electron can't start without that profile: run the installer again where sudo works"])
said('Failed-Diagrams', [yes, ...links, ...plugins, playwright, desktop[0], 'sudo: 3 incorrect password attempts', "Electron can't start without that profile: run the installer again where sudo works", "Diagrams can't draw without Dominus's Electron: run ./install.sh again", ...done])
said('Failed-NoApp', [yes, ...links, ...plugins, playwright, `This release has no desktop app (${ROOT}/versions/${VERSION}/desktop/electron/electron is missing)`])
said('Failed-Electron', [yes, ...devLinks, '==> [desktop] npm ci', '==> [desktop] build', "==> [electron] fetching Electron's binary", "Electron's binary isn't in /home/dev/projects/dominus/desktop/node_modules/electron/dist: run node node_modules/electron/install.js there and look at what it says"])
said('Failed-Update', [yes, ...links, '==> Claude Code plugin dominus@dominus (update)', "    couldn't update dominus@dominus: run claude plugin update dominus@dominus --scope user", '==> Claude Code plugin diagram-pane@dominus (update)', ...done])
said('Failed-Settings', ['install walkthrough failed: settings.json is broken, fix it by hand first: Unexpected end of JSON input'])
const source = readFileSync(join(REPO, 'install.sh'), 'utf8')
said('Help', /usage\(\) \{\n {2}cat <<'EOF'\n([\s\S]*?)\nEOF/.exec(source)[1].split('\n'))
said('Links', [devLinks[0], '  ok      ~/.local/share/dominus/versions/dev', '  ok      ~/.local/share/dominus/current -> versions/dev', '  link    ~/.local/bin/dominus', '==> Done'])
said('Desktop-Only', ['==> [desktop] build', desktop[1]])
said('Bad-Argument', ['unknown argument: --force (--reconfigure, --yes, --dev, --links, --desktop)'])
said('Bad-Dev', ['--dev needs a git checkout'])
said('Bad-Target', ['DOMINUS_TARGET only goes with --links: it moves where the links go, not what gets installed'])
writeFileSync(join(DIST, "install-gallery.json"), JSON.stringify(screens, null, 1))
for (const [k, v] of Object.entries(screens)) console.log(k, v.lines.length, Math.max(...v.lines.map(l => l.replace(/\x1b\[[\d;]*m/g, '').length)), v.cursor)
for (const f of failed) console.log('FAILED', f)
process.exit(failed.length ? 1 : 0)
