import { Outcome } from './result.mjs'

/** @typedef {import('./result.mjs').Result} Result */
/** @typedef {{ id: number, status: string, conclusion: string | null, event: string, created_at: string, html_url: string, head_sha: string }} Run */

const DAY_MS = 24 * 3600_000
const TONIGHT_MS = DAY_MS / 2
const MARKS = { [Outcome.Passed]: '✅', [Outcome.Failed]: '❌', [Outcome.TimedOut]: '⏱️', [Outcome.DidNotRun]: '⚠️' }

/** @param {readonly string[]} names @param {readonly Result[]} results @param {string} commit @returns {Result[]} */
export function settle(names, results, commit) {
  return names.map(test => {
    const r = results.find(x => x.test === test)
    if (r?.commit === commit) return r
    const said = r ? `Its result is for another commit, ${r.commit}.` : 'It left no result: its job stopped, or never started. Its log says why.'
    return { test, commit, outcome: Outcome.DidNotRun, seconds: 0, repeat: [`npm run nightly -- ${test}`], said }
  })
}

/** @param {readonly Run[]} runs @param {number} now @returns {Run | undefined} */
export const newestFull = (runs, now) => runs.filter(r => (r.event === 'schedule' || r.event === 'workflow_dispatch') && now - Date.parse(r.created_at) < TONIGHT_MS).sort((a, b) => b.id - a.id)[0]

/** @param {Run | undefined} run @param {string} commit @returns {Result} */
export function suitesResult(run, commit) {
  const base = { test: 'tests.yml', commit: run?.head_sha ?? commit, seconds: 0, url: run?.html_url }
  const repeat = ['gh workflow run tests.yml --ref main']
  if (!run) return { ...base, outcome: Outcome.DidNotRun, repeat, said: 'No nightly or hand-started run of tests.yml in the last 12 hours.' }
  if (run.status !== 'completed') return { ...base, outcome: Outcome.TimedOut, repeat, said: `Still ${run.status} when this report was made.` }
  if (run.conclusion === 'success') return { ...base, outcome: Outcome.Passed, repeat: [], said: '' }
  return { ...base, outcome: run.conclusion === 'timed_out' ? Outcome.TimedOut : Outcome.Failed, repeat, said: `Ended with ${run.conclusion}.` }
}

/** @param {readonly Run[]} runs @param {number} now @param {{ days: number, own: number }} o */
export function nights(runs, now, { days, own }) {
  const dayOf = at => new Date(at).toISOString().slice(0, 10)
  const scheduled = runs.filter(r => r.event === 'schedule').sort((a, b) => b.id - a.id)
  const first = scheduled.at(-1)?.created_at
  if (!first) return []
  return Array.from({ length: days }, (_, i) => dayOf(now - i * DAY_MS))
    .filter(day => day >= dayOf(first))
    .map(day => {
      const run = scheduled.find(r => dayOf(r.created_at) === day)
      return { day, outcome: !run ? Outcome.DidNotRun : run.id === own ? 'this run' : run.status !== 'completed' ? 'still running' : run.conclusion === 'success' ? Outcome.Passed : (run.conclusion ?? 'unknown').replaceAll('_', ' '), commit: run?.head_sha ?? '', url: run?.html_url ?? '' }
    })
}

const linked = (text, url) => (url ? `[${text}](${url})` : text)
const took = seconds => (seconds >= 60 ? `${Math.round(seconds / 60)} min` : seconds ? `${seconds} s` : '')

/** @param {string} text */
function fenced(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(m => m[0].length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}text\n${text}\n${fence}`
}

/** @param {readonly Result[]} results @param {string} commit @param {ReturnType<typeof nights>} past */
export function summary(results, commit, past) {
  const bad = results.filter(r => r.outcome !== Outcome.Passed)
  return [
    `## ${bad.length ? `${bad.length} of ${results.length} did not pass` : `All ${results.length} passed`}`,
    `On commit \`${commit}\``,
    ['| Test | Result | Time | Commit |', '|---|---|---|---|', ...results.map(r => `| ${linked(r.test, r.url)} | ${MARKS[r.outcome]} ${r.outcome} | ${took(r.seconds)} | \`${r.commit.slice(0, 12)}\` |`)].join('\n'),
    ...bad.flatMap(r => [`### ${r.test}: ${r.outcome}`, 'Repeat it with:', fenced(r.repeat.join('\n')), fenced(r.said)]),
    ...(past.length ? ['## Last nights', ['| Night (UTC) | Result | Commit |', '|---|---|---|', ...past.map(n => `| ${linked(n.day, n.url)} | ${n.outcome} | ${n.commit ? `\`${n.commit.slice(0, 12)}\`` : ''} |`)].join('\n')] : []),
    '',
  ].join('\n\n')
}
