import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Outcome, isResult } from './result.mjs'
import { newestFull, nights, settle, suitesResult, summary } from './summary.mjs'
import { pick } from './tests.mjs'

const NIGHTS = 14
const GH_MS = 60_000

const [dir = ''] = process.argv.slice(2)
const { REPO: repo = '', COMMIT: commit = '', TESTS: tests = '', GITHUB_RUN_ID: own = '', GITHUB_STEP_SUMMARY: page } = process.env
if (!dir || !commit || !/^\d+$/.test(own) || !/^[\w.-]+\/[\w.-]+$/.test(repo)) {
  console.error('usage: REPO=owner/repo COMMIT=<sha> GITHUB_RUN_ID=<id> [TESTS=<names>] node tests/nightly/report.mjs <folder of results>')
  process.exit(2)
}

/** @type {string[]} */
const notes = []

/** @param {unknown} err @param {string} what */
function note(err, what) {
  notes.push(`${what}: ${err instanceof Error ? err.message : String(err)}`)
}

/** @param {string[]} args */
const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', timeout: GH_MS, maxBuffer: 64 * 1024 * 1024 })

/** @param {string} path @param {string} what @returns {any} */
function ask(path, what) {
  try {
    return JSON.parse(gh('api', `repos/${repo}/actions/${path}`))
  } catch (err) {
    note(err, `${what} could not be read from GitHub`)
    return null
  }
}

/** @param {string} workflow @returns {import('./summary.mjs').Run[] | undefined} */
const runsOf = workflow => ask(`workflows/${workflow}/runs?branch=main&exclude_pull_requests=true&per_page=100`, `The runs of ${workflow}`)?.workflow_runs

/** @param {string} file */
function read(file) {
  try {
    const v = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    if (isResult(v)) return [v]
    throw new Error('it is not a result')
  } catch (err) {
    note(err, `${file} could not be read`)
    return []
  }
}

if (!existsSync(dir)) {
  try {
    gh('run', 'download', own, '--repo', repo, '--pattern', 'nightly-*', '--dir', dir)
  } catch (err) {
    note(err, 'The results could not be downloaded')
  }
}
const found = existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.json')).flatMap(read) : []
const jobs = ask(`runs/${own}/jobs?filter=latest&per_page=100`, "This run's jobs")?.jobs
const results = settle(pick(tests).map(t => t.name), found, commit, jobs ?? [])
if (!tests.trim()) results.push(suitesResult(newestFull(runsOf('tests.yml') ?? [], Date.now()), commit))
const past = nights(runsOf('nightly.yml') ?? [], Date.now(), { days: NIGHTS, own: Number(own) })
const text = summary(results, commit, past, notes)
writeFileSync('nightly.json', `${JSON.stringify({ commit, results }, null, 2)}\n`)
if (page) appendFileSync(page, text)
console.log(text)
process.exitCode = jobs && results.every(r => r.outcome === Outcome.Passed) ? 0 : 1
