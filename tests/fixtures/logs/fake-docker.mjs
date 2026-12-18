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

if (argv[0] === 'ps') {
  for (const c of list()) print(`${[c.id, c.name, c.state, c.says, c.image, c.project ?? '', c.service ?? '', c.folder ?? '', c.n ?? ''].join('\t')}\n`)
} else if (argv[0] === 'inspect') {
  const ids = argv.slice(argv.indexOf('-f') + 2)
  for (const c of list().filter(c => ids.includes(c.id))) print(`${[c.id, c.state, c.startedAt ?? '2026-12-16T10:00:00Z', c.state === 'running' ? 0 : (c.exit ?? 0), c.state === 'running' ? false : (c.oom ?? false), c.restarts ?? 0].join('|')}\n`)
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
  setInterval(() => {
    const now = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const end = now.lastIndexOf('\n') + 1
    for (const l of now.slice(at, end).split('\n').filter(Boolean)) print(`${l}\n`)
    at = Math.max(at, end)
    const still = list().find(x => x.id === id)
    if (still?.state !== 'running' || still.startedAt !== c.startedAt) process.exit(0)
  }, 60)
} else fail(`docker: '${argv[0]}' is not a docker command.`)
