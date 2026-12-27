export const LABEL = 'flaky-test'
export const TITLE = 'Flaky tests'
export const ABOUT = 'Each comment is a CI job that failed and then passed on a rerun of the same commit. Find the cause and fix the race in the test or the code. Close this once none is left, and the next flake opens a new one.'

const MOST_NAMES = 20
const LONGEST = 200

export type Job = { id: number; name: string; conclusion: string | null }
export type Flake = { attempt: number; job: string; tests: string[] }
export type Run = { html_url: string; head_sha: string; head_branch: string }

export const failedJobs = (jobs: readonly Job[]): Job[] => jobs.filter(j => (j.conclusion === 'failure' || j.conclusion === 'timed_out') && j.name !== 'ci-ok')

export function failedTests(log: string): string[] {
  const lines = log.split('\n').map(l => l.replace(/^\d{4}-\d\d-\d\dT\S+Z /, '').replace(/\u001b\[[0-9;]*m/g, '').trimEnd())
  const from = lines.findLastIndex(l => l.startsWith('FAILED: '))
  if (from < 0) return []
  const rest = lines.slice(from + 1)
  const end = rest.findIndex(l => !l.startsWith('  ✖ '))
  return [...new Set(rest.slice(0, end < 0 ? undefined : end).map(l => l.slice('  ✖ '.length)))]
}

const code = (text: string): string => `\`${text.replace(/[`\r\n]/g, ' ').slice(0, LONGEST)}\``

export function report(run: Run, flakes: readonly Flake[]): string {
  const lines = flakes.flatMap(f => {
    const shown = f.tests.slice(0, MOST_NAMES).map(name => `  - ${code(name)}`)
    const more = f.tests.length - shown.length
    return [`- ${code(f.job)}, attempt ${f.attempt}${shown.length ? '' : ': its log names no test'}`, ...shown, ...(more > 0 ? [`  - and ${more} more`] : [])]
  })
  return [`Passed on a rerun: ${run.html_url}`, `Commit ${run.head_sha.slice(0, 12)} on ${code(run.head_branch)}`, '', ...lines].join('\n')
}
