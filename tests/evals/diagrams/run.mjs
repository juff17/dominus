import { execFile, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { pictureOf, readRun, scoreOf } from './read.mjs'
import { tableOf } from './summary.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const { values: o } = parseArgs({
  options: {
    name: { type: 'string', default: 'latest' },
    plugin: { type: 'string', default: join(HERE, '../../../plugins/diagram-pane') },
    model: { type: 'string', default: 'opus' },
    effort: { type: 'string', default: 'medium' },
    judge: { type: 'string', default: 'opus' },
    runs: { type: 'string', default: '3' },
    only: { type: 'string', default: '' },
    mode: { type: 'string', default: '' },
    at: { type: 'string', default: '6' },
    from: { type: 'string', default: '' },
    requests: { type: 'string', default: join(HERE, 'requests.json') },
  },
})

const MODES = {
  mermaid: 'Use the make-diagram skill in its plain Mermaid mode, not its high-quality mode.',
  quality: 'Use the make-diagram skill in its high-quality mode, not its Mermaid mode.',
}
const LIMIT_MS = 15 * 60_000
const plugin = resolve(o.plugin)
const rubric = readFileSync(join(HERE, 'rubric.md'), 'utf8')
const requests = JSON.parse(readFileSync(o.requests, 'utf8')).filter(r => !o.only || o.only.split(',').includes(r.id))
const modes = Object.keys(MODES).filter(m => !o.mode || m === o.mode)
const work = o.from ? resolve(o.from) : mkdtempSync(join(tmpdir(), 'diagram-bench-'))
const BACKDROP = JSON.parse(readFileSync(join(HERE, '../../../theme/app.json'), 'utf8')).palette.well
const run = promisify(execFile)

const taskOf = r => `${r.ask}\n\nThe facts, which are all you need:\n${r.facts.map(f => `- ${f}`).join('\n')}`

function claude(args, prompt, cwd, env = {}) {
  return new Promise((done, failed) => {
    const child = spawn('claude', ['-p', ...args, '--strict-mcp-config', '--permission-mode', 'dontAsk', '--no-session-persistence'], { cwd, env: { ...process.env, CLAUDECODE: '', ...env }, stdio: ['pipe', 'pipe', 'pipe'], timeout: LIMIT_MS })
    let out = ''
    let err = ''
    child.stdout.on('data', b => (out += b))
    child.stderr.on('data', b => (err += b))
    child.on('error', failed)
    child.on('close', code => done({ code, out, err }))
    child.stdin.end(prompt)
  })
}

function cacheIn(dir) {
  const cache = join(dir, 'cache')
  mkdirSync(cache, { recursive: true })
  const fonts = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'fontconfig')
  if (existsSync(fonts)) symlinkSync(fonts, join(cache, 'fontconfig'))
  return cache
}

async function drawOnce({ request, mode, run: nth }) {
  const dir = join(work, `${request.id}-${mode}-${nth}`)
  const events = join(dir, 'events.jsonl')
  const cache = o.from ? join(dir, 'cache') : cacheIn(dir)
  const prompt = `${taskOf(request)}\n\n${MODES[mode]} Draw it as one picture.`
  const ran = o.from ? { out: readFileSync(events, 'utf8'), err: '' } : await claude(
    ['--model', o.model, '--effort', o.effort, '--plugin-dir', plugin, '--tools', 'Read,Skill', '--allowedTools', 'Skill', `Read(/${plugin}/skills/**)`, 'mcp__diagram-pane', '--output-format', 'stream-json', '--include-partial-messages', '--verbose'],
    prompt,
    dir,
    { XDG_CACHE_HOME: cache },
  )
  if (!o.from) writeFileSync(events, ran.out)
  const measured = readRun(ran.out)
  const kept = join(dir, 'picture.png')
  const drawn = join(cache, 'claude-diagram-pane')
  const picture = pictureOf(existsSync(drawn) ? readdirSync(drawn) : [])
  if (!o.from && measured.shown && picture) copyFileSync(join(drawn, picture), kept)
  if (!measured.shown || !existsSync(kept)) return { ...measured, shown: false, picture: '', error: ran.err.slice(-300) || measured.said }
  return { ...measured, picture: kept, error: '' }
}

async function judge(request, picture) {
  const dir = mkdtempSync(join(work, 'judge-'))
  const file = join(dir, 'picture.png')
  await run('convert', [picture, '-background', BACKDROP, '-flatten', file], { timeout: 60_000 })
  const ran = await claude(['--model', o.judge, '--effort', 'medium', '--tools', 'Read', '--allowedTools', `Read(/${dir}/**)`, '--output-format', 'json'], `${rubric}\n\nThe request:\n\n${taskOf(request)}\n\nThe picture: ${file}`, dir)
  if (ran.code !== 0) throw new Error(`the judge stopped with ${ran.code}: ${(ran.err || ran.out).slice(-300)}`)
  return scoreOf(ran.out)
}

const messageOf = error => (error instanceof Error ? error.message : String(error))

async function scored(request, drawn) {
  if (!drawn.shown) return { quality: 0, faults: ['no picture'] }
  try {
    return await judge(request, drawn.picture).catch(() => judge(request, drawn.picture))
  } catch (error) {
    return { quality: null, faults: [`not scored: ${messageOf(error)}`] }
  }
}

async function measure(job) {
  const { request, mode, run: nth } = job
  const drawn = await drawOnce(job)
  const row = { request: request.id, mode, run: nth, ...drawn, ...(await scored(request, drawn)) }
  process.stderr.write(`${request.id} ${mode} ${nth}: ${row.shown ? `${row.seconds}s, ${row.tokens} tokens, ${row.attempts} tries, quality ${row.quality ?? row.faults[0]}` : `no picture: ${row.error}`}\n`)
  return row
}

const jobs = Array.from({ length: Number(o.runs) }, (_, i) => requests.flatMap(request => modes.map(mode => ({ request, mode, run: i + 1 })))).flat()
const rows = []
const queue = [...jobs]
async function takeJobs() {
  const job = queue.shift()
  if (!job) return
  try {
    rows.push(await measure(job))
  } catch (error) {
    process.stderr.write(`${job.request.id} ${job.mode} ${job.run} failed: ${messageOf(error)}\n`)
    rows.push({ request: job.request.id, mode: job.mode, run: job.run, ...readRun(''), picture: '', error: messageOf(error), quality: 0, faults: ['the run failed'] })
  }
  await takeJobs()
}
await Promise.all(Array.from({ length: Number(o.at) }, takeJobs))
const order = row => jobs.findIndex(j => j.request.id === row.request && j.mode === row.mode && j.run === row.run)
rows.sort((a, b) => order(a) - order(b))

const models = [...new Set(rows.map(r => r.model))]
const result = { name: o.name, date: new Date().toISOString().slice(0, 10), models, effort: o.effort, judge: o.judge, runs: Number(o.runs), rows: rows.map(({ picture, said, error, ...row }) => row) }
const file = join(HERE, 'results', `${o.name}.json`)
writeFileSync(file, `${JSON.stringify(result, null, 1)}\n`)
process.stdout.write(`${tableOf(result)}\n\nPictures: ${work}\nResults: ${file}\n`)
process.exit(rows.every(r => r.shown && r.quality !== null) ? 0 : 1)
