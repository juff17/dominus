import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { check } from './openapi.mjs'
import { world } from './world.mjs'

let w
let d

async function call(method, path, body) {
  const res = await d.call(method, path, body)
  assert.deepEqual(check(method, path, res), [], `${method} ${path} answered ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`)
  return res
}
const get = path => call('GET', path)
const post = (path, body = {}) => call('POST', path, body)

before(async () => {
  w = await world()
  d = await w.dominusd()
})
after(async () => {
  await w?.close()
})

test('tickets: an Add details note reaches the worker prompt, and the context chips answer per role', async () => {
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await call('PUT', '/v1/tickets/board?wait=true', { boardId: '42' })).status, 200)
  await call('POST', '/v1/tickets/refresh?wait=true')
  assert.equal((await post('/v1/tickets/ENG-2/agents', { role: 'review', context: 'x'.repeat(2001) })).status, 422)
  const noted = await call('POST', '/v1/tickets/ENG-2/agents?wait=true', { role: 'review', context: 'Skip the v1 export.' })
  assert.equal(noted.body.isOk, true, JSON.stringify(noted.body))
  assert.match((await w.waitCall(c => c.args[0] === '--session-id' && c.args.at(-1).includes('Skip the v1 export'), 'ticket context')).args.at(-1), /\nContext from the user:\nSkip the v1 export\.$/)
  assert.deepEqual((await get('/v1/tickets/ENG-1/context?role=work')).body, { max: 2000, chips: [] })
  assert.equal((await get('/v1/tickets/ENG-1/context?role=boss')).status, 422)
  assert.equal((await get('/v1/tickets/ENG-99/context?role=review')).status, 404)
})

test('tickets: a type’s and a priority’s icon come from Jira, and nothing else on its site can be read that way', async () => {
  const ticket = (await get('/v1/tickets')).body.tickets.find(x => x.key === 'ENG-4')
  assert.deepEqual([ticket.type, ticket.typeIcon, ticket.priorityIcon], ['bug', '/images/icons/issuetypes/bug.svg', '/images/icons/priorities/high.svg'])
  const icon = await get(`/v1/tickets/icons?path=${encodeURIComponent(ticket.typeIcon)}`)
  assert.equal(icon.status, 200)
  assert.equal((await get('/v1/tickets/icons?path=%2Fimages%2Ficons%2Fgone.svg')).status, 404)
  assert.equal((await get('/v1/tickets/icons?path=%2Frest%2Fapi%2F3%2Fmyself')).status, 404)
  assert.equal((await get('/v1/tickets/icons')).status, 422)
})

test('tickets: details give the text as Markdown, links and comments, and say why when Jira has no answer', async () => {
  const { details, err } = (await get('/v1/tickets/ENG-1/details')).body
  assert.equal(err, null)
  assert.match(details.description, /^As a partner.*\n\n## Acceptance Criteria\n\n- \[ \] The 101st call in a minute returns 429\n- \[x\] Other tenants are not affected$/s)
  assert.deepEqual([details.reporter, details.labels, details.links[0].how, details.links[0].key], ['Sam Lee', ['exports'], 'blocks', 'ENG-4'])
  assert.deepEqual(details.fields.map(f => [f.name, f.kind, f.value]), [
    ['Design', 'link', 'https://design.example.com/exports'],
    ['Due date', 'date', '2027-01-15'],
    ['Product area', 'text', 'Partners / Exports'],
    ['Reviewers', 'person', 'Sam Lee, Kit Moss'],
    ['Rollout notes', 'long', 'Turn it on for one partner first.'],
    ['Software engineer', 'person', 'Robin Vale'],
  ])
  assert.deepEqual([details.commentCount, details.comments[0].by, details.comments[0].body], [1, 'Sam Lee', 'Partners share one key, so limit per tenant.'])
  const none = (await get('/v1/tickets/ENG-2/details')).body
  assert.equal(none.details, null)
  assert.match(none.err, /404/)
  assert.equal((await get('/v1/tickets/ENG-99/details')).status, 404)
})
