const NAMES: readonly [RegExp, string][] = [
  [/^\/v1\/agents\/[^/]+\/changes/, 'the changes'],
  [/^\/v1\/agents/, 'the agents'],
  [/^\/v1\/approval-history/, 'the history'],
  [/^\/v1\/automations/, 'the rules'],
  [/^\/v1\/diagrams/, 'the diagrams'],
  [/^\/v1\/dictation/, 'the dictation setup'],
  [/^\/v1\/environments/, 'the environments'],
  [/^\/v1\/folders/, 'the folders'],
  [/^\/v1\/history/, 'the past sessions'],
  [/^\/v1\/hub/, 'the Hub’s layout'],
  [/^\/v1\/jira/, 'the Jira login'],
  [/^\/v1\/logins/, 'the logins'],
  [/^\/v1\/logs\/chats/, 'the log chats'],
  [/^\/v1\/logs\/comments/, 'the log comments'],
  [/^\/v1\/logs/, 'the log places'],
  [/^\/v1\/monitors/, 'the monitors'],
  [/^\/v1\/pipelines/, 'the pipelines'],
  [/^\/v1\/prompts/, 'your instructions'],
  [/^\/v1\/proposals/, 'the proposal'],
  [/^\/v1\/prs/, 'your PRs'],
  [/^\/v1\/repos/, 'your repos'],
  [/^\/v1\/settings/, 'the settings'],
  [/^\/v1\/terminal/, 'the terminal setup'],
  [/^\/v1\/tickets\/drafts/, 'the drafts'],
  [/^\/v1\/tickets\/fields/, 'the ticket fields'],
  [/^\/v1\/tickets/, 'the board'],
  [/^\/v1\/todos/, 'the list'],
  [/^\/v1\/watchers/, 'the watchers'],
]

export const readName = (path: string): string => NAMES.find(([at]) => at.test(path))?.[1] ?? path

export const couldntRead = (what: string, why: string): string => `Couldn’t read ${what}: ${why}`
