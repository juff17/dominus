import { manyLines, notOneOf, quietLog, unclean } from '../clean.mjs'
import { fromDesktop } from '../desktop.mjs'
import { brokenJson, mutated, text } from '../junk.mjs'
import { SITE_URL } from '../../fixtures/names.ts'

const PHASES = ['todo', 'doing', 'done']
const LEAVES = ['text', 'hardBreak', 'mention', 'status', 'emoji', 'date', 'inlineCard']
const BLOCKS = ['paragraph', 'heading', 'codeBlock', 'blockquote', 'panel', 'expand', 'table', 'tableRow', 'tableCell', 'tableHeader', 'rule', 'blockCard', 'media', 'bulletList', 'orderedList', 'taskList', 'listItem', 'taskItem', 'mediaSingle', 'constructor']
const MARKS = [[{ type: 'strong' }], [{ type: 'em' }, { type: 'strong' }], [{ type: 'code' }], []]
const HREFS = ['https://acme.dev/a', 'javascript:alert(1)', 'https://a.dev/)x', 'HTTPS://A.dev/b c']
const WORDS = ['ENG-1', '|', '`', '```', '~~~', '- ', '1. ', '# ', '[x] ', '](', 'https://a.dev', '\n', '\n\n', '> ', '<!--', '**', '![', '*a ', '\x019\x01', '\x010\x01']

const ISSUE = { key: 'ENG-1', id: '10001', fields: { summary: 'Add rate limits', status: { id: '3', name: 'Doing', statusCategory: { key: 'indeterminate' } }, assignee: { accountId: 'me-1', displayName: 'Me' }, priority: { name: 'High' }, issuetype: { name: 'Story' }, updated: '2026-11-22T10:00:00Z', parent: { key: 'ENG-90', fields: { summary: 'Epic' } }, customfield_10016: 3, components: [{ name: 'api' }], labels: ['exports'], reporter: { displayName: 'Sam' }, issuelinks: [{ type: { inward: 'is blocked by', outward: 'blocks' }, outwardIssue: { key: 'ENG-4', fields: { summary: 'x', status: { name: 'To Do', statusCategory: { key: 'new' } } } } }] } }
const ANSWERS = [
  [/\/myself/, { accountId: 'me-1', displayName: 'Me' }],
  [/tenant_info/, { cloudId: 'cloud-1' }],
  [/\/configuration/, { name: 'Payments', columnConfig: { columns: [{ name: 'To Do', statuses: [{ id: '1' }] }, { name: 'Doing', statuses: [{ id: '3' }] }, { name: 'Done', statuses: [{ id: '5' }] }] }, estimation: { field: { fieldId: 'customfield_10016' } } }],
  [/\/status$/, [{ id: '1', statusCategory: { key: 'new' } }, { id: '3', statusCategory: { key: 'indeterminate' } }, { id: '5', statusCategory: { key: 'done' } }]],
  [/\/sprint\?/, { values: [{ id: 8, name: 'Sprint 42', state: 'active', startDate: '2026-11-18T00:00:00Z' }, { id: 9, name: 'Next', state: 'future' }] }],
  [/\/sprint\/.*\/issue/, { issues: [ISSUE, { ...ISSUE, key: 'ENG-2' }], isLast: true, nextPageToken: null, total: 2 }],
  [/\/comment\?/, { total: 1, comments: [{ id: '1', author: { displayName: 'Sam' }, created: '2026-11-21T09:00:00.000+0000', body: null }] }],
  [/\/transitions/, { transitions: [{ id: '21', name: 'Start', to: { id: '3', name: 'Doing' }, isAvailable: true, fields: {} }] }],
  [/\/board\?/, { values: [{ id: 42, name: 'Payments', location: { projectKey: 'ENG' } }], isLast: true }],
  [/\/issue\//, ISSUE],
]

/** @param {import('../rng.mjs').Rng} r */
function node(r, depth = 0) {
  const isLeaf = depth > 6 || r.chance(0.4)
  const type = r.pick(isLeaf ? LEAVES : BLOCKS)
  const attrs = { text: text(r, WORDS), url: r.pick(HREFS), level: r.pick([1, 3, 99, 'x']), order: r.pick([1, 5, null, 'x']), state: r.pick(['DONE', 'TODO']), timestamp: r.pick(['1700000000000', 'x', 1e20]), language: text(r, WORDS), title: text(r, WORDS), alt: 'a' }
  if (isLeaf) return { type, text: text(r, WORDS), attrs, marks: r.chance(0.2) ? [{ type: 'link', attrs: { href: r.pick(HREFS) } }] : r.pick(MARKS) }
  return { type, attrs, content: Array.from({ length: r.int(4) }, () => node(r, depth + 1)) }
}

const doc = r => ({ type: 'doc', version: 1, content: Array.from({ length: 1 + r.int(4) }, () => node(r)) })
const linksIn = shown => (Array.isArray(shown) ? shown.flatMap(linksIn) : typeof shown === 'object' && shown !== null ? [...(typeof shown.href === 'string' ? [shown.href] : []), ...Object.values(shown).flatMap(linksIn)] : [])

export async function open() {
  const { jiraClient } = await import('../../../backend/clients/jira/jira.ts')
  const { parseText } = await import('../../../backend/clients/jira/ticket-text.ts')
  const { fieldSpecs, issueBody, missingRequired, sprintField } = await import('../../../backend/clients/jira/jira-writer.ts')
  const { fieldValue, refusedFields } = await import('../../../backend/clients/jira/field-values.ts')
  const { isBoard, scoutText, handoffFacts, factLines } = await import('../../../backend/clients/jira/tracker.ts')
  const { ticketKey } = await import('../../../backend/services/approvals/jira.ts')
const { wiki } = await import('../../../backend/clients/jira/wiki.ts')
  const { blocks } = await fromDesktop('renderer/markdown.ts')
  const notes = { client: 0, documents: 0, fields: 0 }
  let shown = ''

  function clientFor(r) {
    const said = []
    let calls = 0
    const fetch = async url => {
      if (++calls > 200) throw new Error('it asked Jira more than 200 times')
      const path = url.replace(/^https:\/\/[^/]+/, '')
      const had = ANSWERS.find(([re]) => /** @type {RegExp} */ (re).test(path))?.[1] ?? {}
      const own = had === ISSUE ? { ...ISSUE, fields: { ...ISSUE.fields, description: doc(r) } } : had
      const body = brokenJson(r, JSON.stringify(mutated(r, own, 0.02)))
      const status = r.chance(0.95) ? 200 : r.pick([204, 302, 400, 401, 403, 404, 429, 500])
      said.push(`${status} ${path.slice(0, 100)}\n    ${body.slice(0, 1500)}`)
      shown = said.join('\n  ')
      return { ok: status < 300, status, headers: { get: () => r.pick([null, '30', 'x', '-1']) }, text: async () => body }
    }
    return jiraClient({ config: { site: SITE_URL, email: 'a@b', token: 't', kind: r.pick(['scoped', 'classic']), cloudId: '', boardId: '42', teamId: '', fieldDefaults: [] }, fetch, log: quietLog })
  }

  async function client(r) {
    notes.client++
    const c = clientFor(r)
    const got = [await c.board({ fresh: true, reconcile: ['ENG-1'] }), await c.text('ENG-1'), await c.details('ENG-1'), await c.boards('x'), await c.move('ENG-1', ['3']), await c.me()]
    const [board] = /** @type {any[]} */ (got)
    if (board.ok) {
      const bad = board.value.columns.map(x => notOneOf(x.phase, PHASES, 'a column’s phase')).find(Boolean)
      if (bad) return bad
      if (!isBoard(JSON.parse(JSON.stringify(board.value)))) return 'a board Dominus then can’t read from its own cache'
      for (const ticket of [...board.value.mine, ...board.value.unassigned]) {
        if (!ticket.url.startsWith(`${SITE_URL}/browse/`)) return 'a ticket with a link to another site'
        const lines = factLines(handoffFacts('jira', SITE_URL, ticket, board.value))
        const odd = lines.find(l => manyLines(l))
        if (odd) return `a fact line that is more than one line: ${JSON.stringify(odd)}`
        scoutText(ticket, null)
      }
    }
    return unclean(got)
  }

  function documents(r) {
    notes.documents++
    const issue = { fields: { ...ISSUE.fields, description: mutated(r, doc(r), 0.01) } }
    shown = JSON.stringify(issue.fields.description)
    const got = parseText(issue, { comments: [{ body: doc(r) }] }, key => `${SITE_URL}/browse/${encodeURIComponent(key.toWellFormed())}`, url => url)
    const bad = linksIn(blocks(got.description)).find(url => !/^https?:\/\//i.test(url))
    if (bad !== undefined) return `a link in a ticket that leads to ${JSON.stringify(bad)}`
    if (wiki(got.description, new Map()).includes('undefined')) return 'a Jira comment says undefined, which nobody wrote'
    return unclean(got)
  }

  function fields(r) {
    notes.fields++
    const meta = mutated(r, [{ fieldId: 'priority', name: 'Priority', required: true, schema: { type: 'priority' }, allowedValues: [{ id: '3', name: 'Medium' }] }, { fieldId: 'customfield_10050', name: 'Team', required: true, schema: { type: 'array', items: 'option', custom: 'com.pyxis.greenhopper.jira:gh-sprint' }, allowedValues: [{ id: '7', value: 'Billing' }] }, { fieldId: 'customfield_1', name: 'Points', schema: { type: 'number' } }], 0.05)
    shown = JSON.stringify(meta)
    const specs = fieldSpecs(meta)
    const sprint = sprintField(meta)
    const values = specs.map(f => fieldValue(f, text(r)))
    refusedFields(specs, text(r, specs.map(f => f.name)), specs.map(f => f.id))
    const t = /** @type {any} */ ({ project: 'ENG', type: '1', title: text(r), body: text(r, WORDS), custom: Object.fromEntries(specs.map(f => [f.id, text(r)])), labels: [] })
    missingRequired(t, /** @type {any} */ ({ id: '1', name: 'Story', fields: specs, sprint }))
    try {
      issueBody(t, new Map())
      ticketKey(r.chance(0.5) ? `${SITE_URL}/browse/${text(r, WORDS)}` : text(r), { site: SITE_URL })
    } catch (err) {
      if (!(err instanceof Error) || ['TypeError', 'RangeError', 'URIError'].includes(err.name)) throw err
    }
    return unclean([specs, sprint ?? null, values])
  }

  return { shown: () => shown, notes: () => notes, run: async r => (await r.pick([client, documents, documents, fields])(r)) || null }
}
