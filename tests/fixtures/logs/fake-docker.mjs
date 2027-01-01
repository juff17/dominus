import { appendFileSync, existsSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'

const print = text => {
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length; ) at += writeSync(1, bytes, at)
}
const DIR = process.env.FAKE_LOGS_DIR ?? ''
const argv = process.argv.slice(2)
if (process.env.FAKE_LOGS_CALLS) appendFileSync(process.env.FAKE_LOGS_CALLS, `${JSON.stringify(['docker', ...argv])}\n`)
const list = () => JSON.parse(readFileSync(join(DIR, 'docker.json'), 'utf8')).containers
const fail = msg => {
  process.stderr.write(`${msg}\n`)
  process.exit(1)
}
const KNOWN = ['-a', '--no-trunc', '--format', '--type', '-f', '--follow', '--timestamps', '--since', '--tail']
for (const a of argv) if (/^--?[a-z]/.test(a) && !KNOWN.includes(a)) fail(`unknown flag: ${a}`)
if (JSON.parse(readFileSync(join(DIR, 'docker.json'), 'utf8')).isDown) fail('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?')

const render = (template, fields) =>
  template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, asked) => {
    if (!Object.hasOwn(fields, asked)) fail(`template: :1:2: executing "" at <${asked}>: can't evaluate field ${asked}`)
    return String(fields[asked])
  })
const label = name => `.Label "com.docker.compose.${name}"`

if (argv[0] === 'ps') {
  const format = argv[argv.indexOf('--format') + 1]
  for (const c of list())
    print(`${render(format, { '.ID': argv.includes('--no-trunc') ? c.id : c.id.slice(0, 12), '.Names': c.name, '.State': c.state, '.Status': c.says, '.Image': c.image, [label('project')]: c.project ?? '', [label('service')]: c.service ?? '', [label('project.working_dir')]: c.folder ?? '', [label('container-number')]: c.n ?? '' })}\n`)
} else if (argv[0] === 'inspect') {
  const at = argv.indexOf('-f') + 1
  const ids = argv.slice(at + 1)
  const found = list().filter(c => ids.includes(c.id))
  for (const c of found) {
    const isUp = c.state === 'running'
    print(`${render(argv[at], { '.Id': c.id, '.State.Status': c.state, '.State.StartedAt': c.startedAt ?? '2026-12-16T10:00:00Z', '.State.ExitCode': isUp ? 0 : (c.exit ?? 0), '.State.OOMKilled': isUp ? false : (c.oom ?? false), '.RestartCount': c.restarts ?? 0 })}\n`)
  }
  const gone = ids.find(id => !found.some(c => c.id === id))
  if (gone) fail(argv.includes('--type') ? `Error response from daemon: No such container: ${gone}` : `error: no such object: ${gone}`)
} else if (argv[0] === 'logs') {
  const id = argv.at(-1)
  const c = list().find(x => x.id === id)
  if (!c) fail(`Error response from daemon: No such container: ${id}`)
  if (c.noread) fail('Error response from daemon: configured logging driver does not support reading')
  appendFileSync(join(DIR, 'pids'), `${process.pid}\n`)
  const file = join(DIR, 'docker', `${c.name}.log`)
  const arg = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined)
  const nanos = stamp => (/^\d{4}-/.test(stamp) ? BigInt(Date.parse(`${stamp.slice(0, 19)}Z`)) * 1_000_000n + BigInt((/\.(\d+)/.exec(stamp)?.[1] ?? '').padEnd(9, '0')) : 0n)
  const since = nanos(arg('--since') ?? '')
  const tail = arg('--tail') === 'all' ? Number.POSITIVE_INFINITY : Number(arg('--tail'))
  const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const kept = text.split('\n').filter(l => l && nanos(l.slice(0, l.indexOf(' '))) >= since)
  for (const l of kept.slice(-tail)) print(`${l}\n`)
  if (!argv.includes('--follow') || c.state !== 'running') process.exit(0)
  let at = text.length
  const parent = process.ppid
  setInterval(() => {
    if (process.ppid !== parent) process.exit(0)
    const now = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const end = now.lastIndexOf('\n') + 1
    for (const l of now.slice(at, end).split('\n').filter(Boolean)) print(`${l}\n`)
    at = Math.max(at, end)
    const still = list().find(x => x.id === id)
    if (still?.state !== 'running' || still.startedAt !== c.startedAt) process.exit(0)
  }, 60)
} else fail(`docker: '${argv[0]}' is not a docker command.`)
