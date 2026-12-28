import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Outcome, isResult } from './result.mjs'
import { newestFull, nights, settle, suitesResult, summary } from './summary.mjs'
import { pick } from './tests.mjs'

const NIGHTS = 14

const [dir = ''] = process.argv.slice(2)
const { REPO: repo = '', COMMIT: commit = '', TESTS: tests = '', GITHUB_RUN_ID: own, GITHUB_STEP_SUMMARY: page } = process.env
if (!dir || !commit || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error('usage: REPO=owner/repo COMMIT=<sha> [TESTS=<names>] node tests/nightly/report.mjs <folder of results>')
  process.exit(2)
}

/** @param {string} workflow @returns {import('./summary.mjs').Run[]} */
const runsOf = workflow => JSON.parse(execFileSync('gh', ['api', `repos/${repo}/actions/workflows/${workflow}/runs?branch=main&exclude_pull_requests=true&per_page=100`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })).workflow_runs

/** @param {string} file */
function read(file) {
  try {
    const v = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    if (isResult(v)) return [v]
    console.error(`${file} is not a result`)
  } catch (err) {
    console.error(`${file} not read: ${err instanceof Error ? err.message : String(err)}`)
  }
  return []
}

const results = settle(pick(tests).map(t => t.name), existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.json')).flatMap(read) : [], commit)
if (!tests.trim()) results.push(suitesResult(newestFull(runsOf('tests.yml'), Date.now()), commit))
const text = summary(results, commit, nights(runsOf('nightly.yml'), Date.now(), { days: NIGHTS, own: Number(own) }))
writeFileSync('nightly.json', `${JSON.stringify({ commit, results }, null, 2)}\n`)
if (page) appendFileSync(page, text)
console.log(text)
process.exitCode = results.every(r => r.outcome === Outcome.Passed) ? 0 : 1
