import { maybeStr, num, str } from '../../../core/json.ts'
import { type Parsed, type Spec, LogsSource, OptKind, Usage, fail, parse } from '../../../agents/watching/args.ts'
import { cli } from '../../../agents/watching/cli.ts'
import { runDocker } from './logs-docker.ts'
import { type Limits, type Out, COMMAND, Filter, LOG, lineOut, readLimits } from './logs-filter.ts'
import { runK8s } from './logs-k8s.ts'
import type { K8sArgs } from './logs-pods.ts'
import { type Write, Exit, settings, sleepS, stoppedByUser } from '../../../agents/watching/shared.ts'

const common = (dedup: number): Spec['options'] => [
  { flags: ['--match'], dest: 'match', kind: OptKind.Append, dflt: [] },
  { flags: ['--only-match'], dest: 'only_match', kind: OptKind.Flag },
  { flags: ['--ignore'], dest: 'ignore', kind: OptKind.Append, dflt: [] },
  { flags: ['--since'], dest: 'since' },
  { flags: ['--dedup'], dest: 'dedup', int: true, dflt: dedup },
]

const TOP: Spec = { prog: COMMAND, positionals: [{ dest: 'source' }], options: [], description: 'Stream a service\'s logs and print only the lines worth acting on.' }

type LogsDeps = { write: Write; limits?: Limits; docker?: (args: LogsArgs, filt: Filter, out: Out) => Promise<void>; k8s?: (args: LogsArgs, filt: Filter, out: Out) => Promise<void> }
export type LogsArgs = { source: LogsSource; containers: string[]; match: string[]; only_match: boolean; ignore: string[]; since: string | null; dedup: number } & K8sArgs

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter(x => typeof x === 'string') : [])
const textOrNull = (v: unknown): string | null => maybeStr(v) ?? null

const argsOf = (source: LogsSource, p: Parsed): LogsArgs => ({
  source,
  containers: texts(p.containers),
  match: texts(p.match),
  only_match: p.only_match === true,
  ignore: texts(p.ignore),
  since: textOrNull(p.since),
  dedup: num(p.dedup),
  context: str(p.context),
  namespace: str(p.namespace),
  kubeconfig: textOrNull(p.kubeconfig),
  deployment: textOrNull(p.deployment),
  selector: textOrNull(p.selector),
})

export function parseLogs(argv: readonly string[]): LogsArgs {
  const dedup = settings()['logger.dedup']
  const source = argv[0]
  if (source === undefined) throw fail(TOP, 'the following arguments are required: source')
  if (source === '-h' || source === '--help') throw new Usage(`usage: ${COMMAND} [-h] {docker,k8s} ...\n`, 0, true)
  if (source !== 'docker' && source !== 'k8s') throw fail(TOP, `argument source: invalid choice: ${JSON.stringify(source)} (choose from docker, k8s)`)
  const sub: Spec =
    source === 'docker'
      ? { prog: `${COMMAND} docker`, positionals: [{ dest: 'containers', many: true }], options: common(dedup) }
      : {
          prog: `${COMMAND} k8s`,
          positionals: [],
          options: [
            ...common(dedup),
            { flags: ['--context'], dest: 'context', required: true },
            { flags: ['-n', '--namespace'], dest: 'namespace', required: true },
            { flags: ['--kubeconfig'], dest: 'kubeconfig', help: 'the kubeconfig file kubectl reads (Settings › Monitors › Logs)' },
            { flags: ['--deployment'], dest: 'deployment' },
            { flags: ['-l', '--selector'], dest: 'selector' },
          ],
          exclusive: [{ dests: ['deployment', 'selector'], required: true }],
        }
  const p = parse(sub, argv.slice(1))
  const args = argsOf(source, p)
  if (args.only_match && !args.match.length) throw fail(TOP, '--only-match needs at least one --match')
  return args
}

export async function main(argv: readonly string[], deps: LogsDeps): Promise<number> {
  const args = parseLogs(argv)
  const limits = deps.limits ?? readLimits()
  const out = lineOut(deps.write, limits)
  if (stoppedByUser([COMMAND, ...argv], LOG, undefined, ['--since'])) {
    out('[unwatched] stopped by the user from Monitors; do not re-arm')
    return 0
  }
  const filt = new Filter(args, out, limits)
  const target = args.source === LogsSource.Docker ? args.containers : (args.deployment ?? args.selector)
  LOG.info('watch started', { source: args.source, target, dedup: args.dedup })
  try {
    if (args.source === LogsSource.Docker) await (deps.docker ?? ((a: LogsArgs, f: Filter, o: Out) => runDocker(a.containers, a.since, f, o, sleepS)))(args, filt, out)
    else await (deps.k8s ?? ((a: LogsArgs, f: Filter, o: Out) => runK8s(a, f, o)))(args, filt, out)
  } catch (err) {
    if (err instanceof Exit) return err.code
    throw err
  }
  return 0
}

if (import.meta.main) {
  process.on('SIGINT', () => {
    LOG.info('watch ended', { reason: 'interrupted' })
    process.exit(0)
  })
  await cli(LOG, (argv, write) => main(argv, { write }), process.argv.slice(2))
}
