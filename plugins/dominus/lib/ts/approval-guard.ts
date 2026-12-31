import { envFiles } from './envfile.ts'
import { TEXT_PROGRAMS, assignments, shellScript, walk, wentTooDeep } from './guard-commands.ts'
import { folders, hits, near } from './guard-paths.ts'
import { onlyReads } from './guard-reads.ts'
import { actsOnFound, duLists, findLists, findReads, foundBy, onlyThese, searchReads, searched, under } from './guard-searches.ts'
import { LOG, PYTHON, SHELLS, at, dictOr, escapeRe, fedWords, feedsXargs, get, hasSpace, isDict, truthy, unwrap } from './guard-words.ts'
import { Level } from './log.ts'
import { TEST_ENV_REASON, TEST_ENV_WORD, mcpWords, protectedFiles, testEnvFiles } from './protected.ts'
import { here, isOsError, parentName, parentOf, pathExpanduser, pyName, realpath, resolve, resolvingOnce } from './pypath.ts'

export { LOG } from './guard-words.ts'

export const API_REASON =
  "dominusd's API socket and tokens are the user's: an agent doesn't call the API. Use the dominus MCP " +
  'tools (propose_reply, propose_jira and the rest), and leave approvals to the user in the desktop ' +
  "app's Approvals."
export const JIRA_REASON =
  "The Jira token in .env is the hub's, for posting what the user approves: an agent never reads it or " +
  'posts to Jira itself. Propose the comment with the dominus MCP tool propose_jira, and the hub posts ' +
  'it once the user approves.'
export const SETTINGS_REASON =
  "Settings are the user's, and say which proposals approve themselves: an agent doesn't change " +
  'them. Ask the user to change it in Settings or the desktop app.'
export const CANT_READ_REASON = "The approval guard couldn't read this command; write it more simply."
const JOBS_REASON =
  "Dominus's hidden jobs tmux server is the hub's: an agent can't reach it, or it could control or answer another agent's prompts."

const API_WORD = /(?:^|[/=:{,])agent-hub(?:\/\.?)*\/(?:api\.(?:sock|token)|mcp\.token)\b|\$\{?DOMINUS_(?:API_SOCKET|API_TOKEN_FILE|MCP_TOKEN_FILE)\b/
const JOBS_WORD = /\bdominus-jobs\b|\bDOMINUS_JOBS_(?:SOCKET|DIR)\b/
const SETTINGS_WORD = /agent-hub(?:\/\.?)*\/settings\.json\b|\bAGENT_HUB_SETTINGS\b/
const SETTINGS_PATH = /(?:^|[/=])agent-hub(?:\/\.?)*\/settings\.json(?=\n?$)/
const STORE_WORD = /agent-hub(?:\/\.?)*\/api-tokens\.json\b/
const STORE_PATH = /(?:^|[/=])agent-hub(?:\/\.?)*\/api-tokens\.json(?=\n?$)/
const LONGEST_PATH = 4096
const FILE_TOOLS = new Map([
  ['Read', 'file_path'],
  ['Grep', 'path'],
  ['Write', 'file_path'],
  ['Edit', 'file_path'],
  ['MultiEdit', 'file_path'],
  ['NotebookEdit', 'notebook_path'],
])
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const SEARCHERS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack'])
const READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'jq', 'wc', 'stat', 'ls', 'file', 'diff', 'cmp', 'bat', 'batcat',
  'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'b2sum', 'git', 'gh', 'glab', 'echo', 'printf', 'realpath',
  'readlink', 'dirname', 'basename', 'test', '[', 'du', 'od', 'hexdump', 'strings', 'nl', 'cut', 'tr',
  'column', 'cd', 'pushd', 'mkdir',
])
const LISTERS = new Set([
  'ls', 'stat', 'du', 'cd', 'pushd', 'test', '[', 'realpath', 'readlink', 'dirname', 'basename', 'echo', 'printf', 'mkdir',
])
const FIND_LISTERS = new Set(['ls', 'stat', 'test', '['])
const ENV_WORD = /(?<![\w.-])\.env(?![\w.-])/
const GIT_LOOKS = new Set(['status', 'check-ignore', 'ls-files', 'log', 'add', 'rm', 'mv', 'restore', 'diff-files', 'clean', 'update-index'])

function namesFile(command: string, files: string[], cwd: string): boolean {
  if (!files.length) return false
  const unread: string[] = []
  const walked = walk(command, at(cwd), unread)
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, files))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name)) {
      if (searchReads(words, there, files)) return true
      continue
    }
    if (name === 'git') {
      const k = words.indexOf('grep')
      if (k >= 0) {
        if (words.includes('--no-index') && searchReads(['grep', '-r', ...words.slice(k + 1)], there, files)) return true
        continue
      }
    }
    if (name === 'find') {
      if (findLists(words).some(w => hits(w, there, files))) return true
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), FIND_LISTERS) && findReads(words, there, files)) return true
      continue
    }
    if (c.words.some(w => hits(w, there, files))) return true
    if (feedsXargs(c.words) && fedWords(c.stdin).some(w => hits(w, there, files) || near(w, there, files, false))) return true
    if (!LISTERS.has(name) && words.slice(1).some(w => near(w, there, files, false))) return true
  }
  return files.some(f => unread.some(text => text.includes(pyName(f))))
}

function names(command: string, word: RegExp, cwd: string): boolean {
  const unread: string[] = []
  for (const [c] of walk(command, at(cwd), unread)) {
    if (c.targets.some(t => word.test(t))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name) || (name === 'git' && words[1] === 'grep')) continue
    const code = SHELLS.has(name) || PYTHON.test(name) || feedsXargs(c.words) ? c.stdin : []
    const text = TEXT_PROGRAMS.has(name)
    if (c.words.some(w => !(text && hasSpace(w)) && word.test(w)) || code.some(b => word.test(b))) return true
  }
  return unread.some(t => word.test(t))
}

function writes(command: string, cwd: string, files: string[], word: RegExp, pathWord: RegExp): boolean {
  const unread: string[] = []
  const walked = walk(command, at(cwd), unread)
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, files))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (SEARCHERS.has(name) || READERS.has(name)) continue
    let args = words.slice(1)
    if (name === 'find') {
      if (actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), READERS) && findReads(words, there, files)) return true
      continue
    }
    if (SHELLS.has(name) || name === 'eval') {
      const k = shellScript(args)
      if (k >= 0) args = args.filter((_, j) => j !== k)
    }
    const dirs = folders(files, true)
    if (dirs.has(there.path) || dirs.has(realpath(there.path))) return true
    const inHere = files.filter(f => parentOf(f) === there.path)
    if (args.some(w => word.test(w) || inHere.some(f => w.includes(pyName(f))))) return true
    if (args.some(w => hits(w, there, files) || near(w, there, files) || (!hasSpace(w) && pathWord.test(w)))) return true
  }
  return unread.some(t => word.test(t))
}

function writesSettings(command: string, cwd: string): boolean {
  for (const [c] of walk(command, at(cwd), null)) if (assignments(c.words).some(w => w.startsWith('AGENT_HUB_SETTINGS='))) return true
  return writes(command, cwd, protectedFiles('settings'), SETTINGS_WORD, SETTINGS_PATH)
}

function touchesApi(command: string, cwd: string): boolean {
  const secrets = [...protectedFiles('api', true), ...protectedFiles('apiToken', true), ...protectedFiles('mcpToken', true)]
  return [API_WORD, ...mcpWords(onlyReads(command, cwd))].some(word => names(command, word, cwd)) || namesFile(command, secrets, cwd) || writes(command, cwd, protectedFiles('apiTokens'), STORE_WORD, STORE_PATH)
}

const readsTestEnv = (command: string, cwd: string): boolean => names(command, TEST_ENV_WORD, cwd) || namesFile(command, testEnvFiles(), cwd)

function jiraEnv(): string[] {
  try {
    return [...new Set(envFiles().flatMap(f => [f, resolve(f)]))]
  } catch (e) {
    LOG.warn('jira env unknown', { err: e })
    return []
  }
}

function namesEnv(text: string, whole: RegExp, inFolder: boolean): boolean {
  return whole.test(text) || (inFolder && (ENV_WORD.test(text) || text.includes('loadEnvFile')))
}

function readsJiraEnv(command: string, cwd: string): boolean {
  const env = jiraEnv()
  if (!env.length) return false
  const whole = new RegExp(`(?<![\\w./-])(?:${env.map(escapeRe).join('|')})(?![\\w.-])`)
  const walked = walk(command, at(cwd), [])
  const flat = walked.map(([c]) => c)
  for (const [c, there] of walked) {
    if (c.targets.some(t => hits(t, there, env))) return true
    const words = unwrap(c.words)
    if (!words.length) continue
    const name = pyName(words[0])
    if (name === 'find') {
      if (findLists(words).some(w => hits(w, there, env))) return true
      const named = words.slice(1).some(a => ENV_WORD.test(a) || env.some(path => a.replace(/\/+$/, '').endsWith(path)))
      if (named && actsOnFound(words, flat) && !onlyThese(foundBy(words, flat), FIND_LISTERS) && findReads(words, there, env)) return true
      continue
    }
    if (name === 'git') {
      const sub = words.slice(1).find(w => !w.startsWith('-')) ?? ''
      if (GIT_LOOKS.has(sub) || (sub === 'grep' && !words.includes('--no-index'))) continue
    } else if (name === 'du') {
      if (duLists(words).some(w => hits(w, there, env))) return true
      continue
    } else if (LISTERS.has(name)) continue
    if (SEARCHERS.has(name)) {
      if (searched(words)[0].some(p => hits(p, there, env))) return true
      continue
    }
    if (words.some(w => hits(w, there, env) || (name === 'git' && w.includes(':') && hits(w.slice(w.indexOf(':') + 1), there, env)))) return true
    const inFolder = env.some(path => resolve(there.path) === parentOf(path))
    if (!TEXT_PROGRAMS.has(name) && [...words.slice(1), ...c.stdin].some(t => namesEnv(t, whole, inFolder))) return true
  }
  return false
}

function fileRefusal(tool: string, toolInput: unknown, field: string): string | null {
  const value = get(dictOr(toolInput), field)
  const raw = truthy(value) ? value : ''
  if (typeof raw !== 'string' || !raw) return null
  if (raw.length > LONGEST_PATH) return CANT_READ_REASON
  const path = pathExpanduser(raw)
  let real = path
  try {
    real = resolve(path)
  } catch (e) {
    if (!isOsError(e)) throw e
    LOG.debug('path unresolvable', { err: e })
  }
  const reads = !WRITERS.has(tool)
  const secrets = [...protectedFiles('api', reads), ...protectedFiles('apiToken', reads), ...protectedFiles('mcpToken', reads)]
  const hubFolder = parentName(path) === 'agent-hub'
  const name = pyName(path)
  if (secrets.includes(real) || (hubFolder && (name === 'api.sock' || name === 'api.token' || name === 'mcp.token'))) return API_REASON
  if (tool === 'Grep' && under(real, secrets)) return API_REASON
  const testEnv = testEnvFiles()
  if (testEnv.some(f => real === f || real.startsWith(`${f}/`)) || (tool === 'Grep' && under(real, testEnv))) return TEST_ENV_REASON
  if (WRITERS.has(tool) && (protectedFiles('apiTokens').includes(real) || (hubFolder && name === 'api-tokens.json'))) return API_REASON
  if (WRITERS.has(tool) && (protectedFiles('settings').includes(real) || (hubFolder && name === 'settings.json'))) return SETTINGS_REASON
  if (jiraEnv().includes(real)) return JIRA_REASON
  return null
}

export const decide = (input: string): string | null => resolvingOnce(() => reasonFor(input))

function reasonFor(input: string): string | null {
  let payload: unknown
  try {
    payload = JSON.parse(input)
  } catch (e) {
    LOG.warn('hook input unreadable', { err: e })
    return null
  }
  if (!isDict(payload)) return null
  const tool = get(payload, 'tool_name')
  if (typeof tool === 'object' && tool !== null) throw new TypeError('tool_name is not hashable')
  const field = typeof tool === 'string' ? FILE_TOOLS.get(tool) : undefined
  if (typeof tool === 'string' && field !== undefined) {
    const reason = fileRefusal(tool, get(payload, 'tool_input'), field)
    if (!reason) return null
    LOG.info('file use denied', { tool, path: String(get(dictOr(get(payload, 'tool_input')), field)).slice(0, 500) })
    return reason
  }
  if (tool !== 'Bash') return null
  const value = get(dictOr(get(payload, 'tool_input')), 'command')
  const command = truthy(value) ? value : ''
  if (typeof command !== 'string') return null
  const given = get(payload, 'cwd')
  const cwd = typeof given === 'string' && given ? given : here()
  const started = performance.now()
  wentTooDeep()
  const fields = () => ({ command: command.slice(0, 500), ms: Math.round(performance.now() - started) })
  if (touchesApi(command, cwd)) {
    LOG.info('api use denied', fields())
    return API_REASON
  }
  if (names(command, JOBS_WORD, cwd)) {
    LOG.info('jobs server use denied', fields())
    return JOBS_REASON
  }
  if (readsTestEnv(command, cwd)) {
    LOG.info('test environment read denied', fields())
    return TEST_ENV_REASON
  }
  if (writesSettings(command, cwd)) {
    LOG.info('settings change denied', fields())
    return SETTINGS_REASON
  }
  if (readsJiraEnv(command, cwd)) {
    LOG.info('jira token read denied', fields())
    return JIRA_REASON
  }
  if (wentTooDeep()) {
    LOG.info('command too deep denied', fields())
    return CANT_READ_REASON
  }
  if (LOG.enabled(Level.Debug)) LOG.debug('command allowed', fields())
  return null
}
