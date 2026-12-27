export const LOGIN = 'jd'
export const REPO_NAME = 'gizmo'
export const PROJECT = `${LOGIN}/${REPO_NAME}`
export const APP_PROJECT = `${LOGIN}/app`
export const GROUP_PROJECT = `grp/sub/${REPO_NAME}`
export const TEAM_PROJECT = 'platform/api'
export const GITLAB_HOST = 'gitlab.example.com'
export const CLONE_URL = `git@github.com:${PROJECT}.git`

export const pullUrl = (number: number, project = PROJECT): string => `https://github.com/${project}/pull/${number}`
export const mrUrl = (number: number, project = GROUP_PROJECT, host = 'gitlab.com'): string => `https://${host}/${project}/-/merge_requests/${number}`

export const SITE_URL = 'https://acme.atlassian.net'
export const ACCOUNT_EMAIL = 'me@acme.test'
export const ticketUrl = (key: string): string => `${SITE_URL}/browse/${key}`

export const PROD = 'prod-1'
export const STAGE = 'stage-1'
export const STORE = `${PROD}/petstore`
export const STORE_API = `${STORE}/petstore-api`
export const STORE_WORKER = `${STORE}/upload-worker`
export const STAGE_STORE = `${STAGE}/petstore`
export const STAGE_WORKER = `${STAGE_STORE}/upload-worker`

export const QA_URL = 'https://qa.acme.example'
export const QA_SECRET = 'hunter2-not-real'
export const QA_VALUES = [
  { name: 'BASE_URL', value: QA_URL, isSecret: false },
  { name: 'PASSWORD', value: QA_SECRET, isSecret: true },
]
