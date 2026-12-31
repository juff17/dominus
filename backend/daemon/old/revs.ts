import type { Topic } from '../../server/topics.ts'

const TOPICS_OF: Readonly<Record<string, readonly Topic[]>> = {
  '/v1/agents/*/diagrams': ['diagrams'],
  '/v1/approval-history': ['approval history'],
  '/v1/automations': ['settings', 'environments', 'automations'],
  '/v1/diagrams': ['diagrams', 'history'],
  '/v1/dictation': ['dictation'],
  '/v1/environments': ['environments'],
  '/v1/history': ['history'],
  '/v1/history/*/links': ['past links'],
  '/v1/hub': ['hub'],
  '/v1/jira': ['jira'],
  '/v1/logins': ['logins', 'settings'],
  '/v1/logs/chats': ['logs chats'],
  '/v1/logs/comments': ['logs chats'],
  '/v1/monitors': ['monitors', 'approvals'],
  '/v1/pipelines': ['pipelines', 'approvals', 'settings'],
  '/v1/prompts': ['prompts'],
  '/v1/proposals': ['approvals'],
  '/v1/prs': ['prs', 'approvals', 'settings'],
  '/v1/reports': ['reports'],
  '/v1/repos': ['todos'],
  '/v1/settings': ['settings'],
  '/v1/terminal': ['settings'],
  '/v1/tickets': ['tickets', 'settings'],
  '/v1/tickets/drafts': ['drafts'],
  '/v1/todos': ['todos'],
  '/v1/watchers': ['watchers', 'reports', 'settings'],
}

export const oldRevs = (run: string, versionOf: (topic: Topic) => string): Record<string, string> =>
  Object.fromEntries(Object.entries(TOPICS_OF).map(([path, topics]) => [path, `${run}.${topics.map(versionOf).join('.')}`]))
