import { execFileSync } from 'node:child_process'

import { Risk, type PrFile, type Run, judge, mainIsGreen } from './risk.ts'

const [repo = '', number = ''] = process.argv.slice(2)
if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(number)) {
  console.error('usage: node scripts/merge-risk/run.ts owner/repo <PR number>')
  process.exit(2)
}

const gh = (...args: string[]): string => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const pr = JSON.parse(gh('api', `repos/${repo}/pulls/${number}`)) as { user: { login: string }; draft: boolean; head: { repo: { full_name: string } | null } }
const files = gh('api', '--paginate', '--jq', '.[]', `repos/${repo}/pulls/${number}/files?per_page=100`).split('\n').filter(Boolean).map(line => JSON.parse(line) as PrFile)
const runs = JSON.parse(gh('run', 'list', '--repo', repo, '--workflow', 'tests.yml', '--branch', 'main', '--limit', '1000', '--json', 'conclusion,status,createdAt,event')) as Run[]

const verdict = judge(files, pr.user.login)
const red = mainIsGreen(runs.filter(r => r.event === 'push' || r.event === 'schedule'), Date.now())
const fork = pr.head.repo?.full_name !== repo
const blocked = pr.draft ? 'it is a draft' : fork ? 'it comes from a fork' : red
const merge = verdict.risk === Risk.Low && !blocked
console.log(JSON.stringify({ merge, ...verdict, ...(blocked ? { blocked } : {}) }))
