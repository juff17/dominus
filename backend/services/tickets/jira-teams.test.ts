import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readTeams } from './jira-teams.ts'

const quiet = { debug: () => {} }
const FIELD = 'customfield_10001'
const A = '36885b3c-1bf0-4f85-a357-c5b858c31de4'
const B = '46885b3c-1bf0-4f85-a357-c5b858c31de4'
const C = '56885b3c-1bf0-4f85-a357-c5b858c31de4'
const issue = (id: string, name: string) => ({ key: 'TB-1', fields: { [FIELD]: { id, name } } })

function site(answers: unknown[]) {
  const asked: URLSearchParams[] = []
  const get = async (path: string) => {
    asked.push(new URL(path, 'https://x').searchParams)
    return answers[asked.length - 1] ?? { issues: [], isLast: true }
  }
  return { get, asked }
}

test('teams come from the project’s tickets by name, each search leaving out the ones found', async () => {
  const { get, asked } = site([{ issues: [issue(B, 'Payments'), issue(B, 'Payments')], isLast: false }, { issues: [issue(A, 'Growth')], isLast: true }])
  assert.deepEqual(await readTeams({ get, project: 'TB', field: FIELD, chosen: A, log: quiet }), [{ id: A, name: 'Growth' }, { id: B, name: 'Payments' }])
  assert.deepEqual(
    asked.map(q => q.get('jql')),
    ['project = "TB" AND "Team[Team]" is not EMPTY ORDER BY updated DESC', `project = "TB" AND "Team[Team]" is not EMPTY AND "Team[Team]" not in (${B}) ORDER BY updated DESC`],
  )
  assert.equal(asked[0].get('fields'), FIELD)
})

test('the team in Settings gets its name even when no ticket in the project has it', async () => {
  const { get, asked } = site([{ issues: [], isLast: true }, { issues: [issue(C, 'Platform')], isLast: true }])
  assert.deepEqual(await readTeams({ get, project: 'TB', field: FIELD, chosen: C, log: quiet }), [{ id: C, name: 'Platform' }])
  assert.equal(asked[1].get('jql'), `"Team[Team]" = ${C}`)
})
