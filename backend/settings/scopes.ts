export type Scope = { scope: string; why?: string }

export const JIRA_TOKEN_PAGE = 'https://id.atlassian.com/manage-profile/security/api-tokens'

export const JIRA_SCOPES: readonly Scope[] = [
  { scope: 'read:jira-work' },
  { scope: 'read:jira-user' },
  { scope: 'read:project:jira' },
  { scope: 'read:board-scope:jira-software' },
  { scope: 'read:board-scope.admin:jira-software', why: "the board's column config" },
  { scope: 'read:sprint:jira-software' },
  { scope: 'read:issue-details:jira' },
  { scope: 'read:jql:jira' },
  { scope: 'write:comment:jira', why: 'the comments you approve' },
  { scope: 'write:attachment:jira', why: 'their screenshots' },
  { scope: 'write:jira-work', why: 'moving a ticket you drag to another column' },
]

export const JIRA_CLASSIC = 'A token made without scopes works too: set the token kind to classic.'

export type Grant = { feature: string; fineGrained: string; classic: string }

export const GITHUB_GRANTS: readonly Grant[] = [
  { feature: 'Monitors: your PRs, reviews and pipelines', fineGrained: 'Metadata, Contents, Pull requests, Checks, Commit statuses, Actions: Read', classic: '`repo`, `read:org`' },
  { feature: "pipeline-watch, and pr-babysit's watching", fineGrained: 'the same, Read', classic: '`repo`' },
  { feature: 'pr-babysit approvals: replies to review comments', fineGrained: 'Pull requests: Read and write', classic: '`repo`' },
  { feature: 'Retrying a job, approving a workflow run, cancelling a stuck run', fineGrained: 'Actions: Read and write', classic: '`repo`' },
  { feature: 'Approving a deployment (pr-babysit, Monitors)', fineGrained: "Deployments: Read and write, and you must be one of the environment's reviewers", classic: '`repo`' },
]

export const GITHUB_ONE_OWNER = "A fine-grained token covers one owner (you or one organisation): across several owners, use a classic token (repo, read:org) or the browser login."

export const GITLAB_SCOPES: readonly Scope[] = [
  { scope: 'api', why: 'everything: replies, retrying and playing jobs, approving' },
  { scope: 'read_api', why: 'enough to watch only, with no retries or approvals' },
]

export const GITLAB_NO_WRITE_REPO = "write_repository isn't needed: pushes use your own git credentials."

export type Cli = 'gh' | 'glab'

export const CLI_INSTALL: Record<Cli, string> = {
  gh: 'https://github.com/cli/cli#installation (sudo apt install gh)',
  glab: 'https://gitlab.com/gitlab-org/cli#installation',
}

export const CLI_DEFAULT_HOST: Record<Cli, string> = { gh: 'github.com', glab: 'gitlab.com' }

export const TOKEN_VARS: Record<Cli, readonly string[]> = { gh: ['GH_TOKEN', 'GITHUB_TOKEN'], glab: ['GITLAB_TOKEN'] }

export function loginCommand(cli: Cli, host: string): string {
  const base = cli === 'gh' ? 'gh auth login' : 'glab auth login --use-keyring'
  return host === CLI_DEFAULT_HOST[cli] ? base : `${base} --hostname ${host}`
}

export function scopeLines(cli: Cli): string[] {
  if (cli === 'gh')
    return [
      'GitHub fine-grained token:',
      ...GITHUB_GRANTS.map(g => `  ${g.fineGrained}  (${g.feature})`),
      GITHUB_ONE_OWNER,
    ]
  return ['GitLab token:', ...GITLAB_SCOPES.map(s => `  ${s.scope}  (${s.why})`), GITLAB_NO_WRITE_REPO]
}

export const jiraScopeLines = (): string[] => JIRA_SCOPES.map(s => (s.why ? `${s.scope}  (${s.why})` : s.scope))
