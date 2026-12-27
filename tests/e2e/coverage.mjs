import { readFileSync } from 'node:fs'
import { failure } from '../harness.mjs'
import { nameOf, operations } from './openapi.mjs'

/**
 * @typedef {{ op: string, status: number, isOk: boolean }} Seen
 * @typedef {{ method: string, path: string, op: { responses: Record<string, unknown> } }} Operation
 */

/** @type {Record<string, string>} */
export const UNREACHABLE = {
  'POST /v1/tickets/{ticketKey}/agents 503': 'only in the moment before the first agent list',
  'POST /v1/tickets/{ticketKey}/agents/{role}/reopen 503': 'dominusd always has what it needs to reopen, so only a part of it wired alone answers this',
}

/** @param {Operation} o @param {readonly Seen[]} seen */
function casesOf(o, seen) {
  const mine = seen.filter(s => s.op === nameOf(o))
  const isDone = s => s.status < 300 && s.isOk && (s.status !== 202 || !('200' in o.op.responses))
  const named = Object.keys(o.op.responses).filter(s => Number(s) >= 400)
  return { isNormal: mine.some(isDone), tested: named.filter(s => mine.some(x => String(x.status) === s)), missing: named.filter(s => !mine.some(x => String(x.status) === s)) }
}

/** @param {readonly Operation[]} all @param {readonly Seen[]} seen */
export function gaps(all, seen, unreachable = UNREACHABLE) {
  const found = all.map(o => ({ name: nameOf(o), ...casesOf(o, seen) }))
  const missing = found.flatMap(f => f.missing.map(s => `${f.name} ${s}`))
  return {
    normal: found.filter(f => !f.isNormal).map(f => f.name),
    errors: missing.filter(m => !Object.hasOwn(unreachable, m)),
    stale: Object.keys(unreachable).filter(m => !missing.includes(m)),
  }
}

/** @param {readonly Operation[]} all @param {readonly Seen[]} seen */
export function table(all, seen, unreachable = UNREACHABLE) {
  const rows = all.map(o => {
    const { isNormal, tested, missing } = casesOf(o, seen)
    const isRefusal = s => s === '401' || s === '403'
    const refused = tested.filter(isRefusal)
    const errors = tested.filter(s => !isRefusal(s))
    const left = missing.map(s => (Object.hasOwn(unreachable, `${nameOf(o)} ${s}`) ? `${s} (can’t happen)` : s))
    return `| ${nameOf(o)} | ${isNormal ? 'yes' : 'no'} | ${errors.join(', ')} | ${refused.join(', ')} | ${left.join(', ')} |`
  })
  return ['| Operation | Normal case | Errors | Refused caller | Not tested |', '| --- | --- | --- | --- | --- |', ...rows].join('\n')
}

/** @param {readonly string[]} args */
function main([file, how]) {
  /** @type {Seen[]} */
  const seen = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  if (how === '--table') return console.log(table(operations, seen))
  const { normal, errors, stale } = gaps(operations, seen)
  const said = [
    ...(normal.length ? [failure('No API test gets a successful answer from these. Add one in tests/e2e that checks what the route did, and passes its answer to check().', normal)] : []),
    ...(errors.length ? [failure('No API test gets these errors, which docs/api/openapi.yaml names. Add a test for each, or take it out of the spec if the route never answers it.', errors)] : []),
    ...(stale.length ? [failure('These are tested now or gone from the spec. Take them out of UNREACHABLE in tests/e2e/coverage.mjs.', stale)] : []),
  ]
  if (!said.length) return console.log(`every one of ${operations.length} operations has its normal case and each error tested`)
  console.error(said.join('\n'))
  process.exitCode = 1
}

if (import.meta.main) main(process.argv.slice(2))
