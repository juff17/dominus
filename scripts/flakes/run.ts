import { execFileSync } from 'node:child_process'

import { ABOUT, type Flake, type Job, LABEL, type Run, TITLE, failedJobs, failedTests, report } from './flakes.ts'

const [repo = '', id = ''] = process.argv.slice(2)
if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(id)) {
  console.error('usage: node scripts/flakes/run.ts owner/repo <run id>')
  process.exit(2)
}

const gh = (...args: string[]): string => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 120_000 })
const run = JSON.parse(gh('api', `repos/${repo}/actions/runs/${id}`)) as Run & { run_attempt: number; conclusion: string | null }

function testsOf(job: Job): string[] {
  try {
    return failedTests(gh('api', '--allow-escape-sequences', `repos/${repo}/actions/jobs/${job.id}/logs`))
  } catch (err) {
    console.error(`couldn't read the log of ${job.name}: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}

const flakes: Flake[] = []
for (let attempt = 1; run.conclusion === 'success' && attempt < run.run_attempt; attempt++) {
  const pages = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`)) as { jobs: Job[] }[]
  for (const job of failedJobs(pages.flatMap(p => p.jobs))) flakes.push({ attempt, job: job.name, tests: testsOf(job) })
}

if (flakes.length === 0) {
  console.log('nothing failed before it passed')
} else {
  const body = report(run, flakes)
  const open = JSON.parse(gh('api', `repos/${repo}/issues?state=open&labels=${LABEL}&per_page=100`)) as { number: number; title: string; pull_request?: unknown }[]
  const issue = open.find(i => i.title === TITLE && !i.pull_request)
  if (issue) {
    gh('issue', 'comment', String(issue.number), '--repo', repo, '--body', body)
  } else {
    gh('label', 'create', LABEL, '--repo', repo, '--force', '--description', 'Failed in CI, then passed on a rerun')
    gh('issue', 'create', '--repo', repo, '--title', TITLE, '--label', LABEL, '--assignee', repo.split('/')[0], '--body', `${ABOUT}\n\n${body}`)
  }
  console.log(body)
}
