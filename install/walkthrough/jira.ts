import { JIRA_CLASSIC, JIRA_TOKEN_PAGE, jiraScopeLines } from '../../backend/settings/scopes.ts'
import type { JiraLogin, LoginCheck } from '../../backend/services/tickets/jira.ts'
import { siteUrl } from '../../backend/services/tickets/jira.ts'
import { TokenKind } from '../../backend/settings/env.ts'

export type JiraNow = {
  site: string
  email: string
  kind: 'scoped' | 'classic'
  isTokenSet: boolean
  fromEnv: string[]
}

export type JiraAsk = {
  select: <V>(c: { message: string; choices: { value: V; name: string; description?: string }[]; default?: V }) => Promise<V>
  confirm: (c: { message: string; default: boolean }) => Promise<boolean>
  input: (c: { message: string; default: string; validate?: (v: string) => true | string }) => Promise<string>
  password: (c: { message: string; validate?: (v: string) => true | string }) => Promise<string>
}

export type JiraScreen = { page: (n: number, of: number, notes?: string[]) => void; say?: (line: string) => void }

export type Check = (login: JiraLogin) => Promise<LoginCheck>

export const JIRA_INTRO = [
  'Optional: Tickets, your sprint board. Skip it now and set it any time in Settings › Jira.',
  'Tickets reads the board with a Jira API token, kept in your system keyring (or .env, only you can read it, when there is none) and never shown again.',
]

export const tokenNotes = (): string[] => [
  `Make the token at ${JIRA_TOKEN_PAGE}`,
  'as a token with scopes, and tick these:',
  ...jiraScopeLines().map(l => `  ${l}`),
  JIRA_CLASSIC,
]

export const isSet = (now: JiraNow): boolean => !!(now.site && now.email && now.isTokenSet)

const needed = (what: string) => (v: string): true | string => (v.trim() ? true : `${what} is needed`)

export async function askJira(ask: JiraAsk, screen: JiraScreen, now: JiraNow, check: Check, n: number, of: number): Promise<JiraLogin | null> {
  const envNote = now.fromEnv.length ? [`Set in your environment, which wins over .env: ${now.fromEnv.join(', ')}.`] : []
  screen.page(n, of, [...JIRA_INTRO, ...envNote])
  if (isSet(now)) {
    const change = await ask.confirm({ message: `Jira is set up for ${now.email} on ${now.site}. Change it?`, default: false })
    if (!change) return null
  } else if (!(await ask.confirm({ message: 'Set up Jira for Tickets now?', default: true }))) return null

  let site = now.site
  let email = now.email
  let kind = now.kind
  for (;;) {
    screen.page(n, of, [...JIRA_INTRO, ...envNote, '', ...tokenNotes()])
    site = siteUrl(await ask.input({ message: 'Jira site', default: site, validate: v => (v.trim() ? true : 'Your site, like https://acme.atlassian.net') }))
    email = (await ask.input({ message: 'Email of the Atlassian account', default: email, validate: needed('The email') })).trim()
    kind = await ask.select({
      message: 'Token kind',
      default: kind,
      choices: [
        { value: TokenKind.Scoped, name: 'scoped', description: 'a token with the scopes above' },
        { value: TokenKind.Classic, name: 'classic', description: 'a token made without scopes' },
      ],
    })
    const token = (await ask.password({ message: 'API token', validate: needed('The token') })).trim()
    screen.say?.('Asking Jira who you are…')
    const r = await check({ site, email, token, kind })
    if (r.ok) {
      screen.say?.(`Jira accepted it: you are ${r.name}.`)
      return { site, email, token, kind }
    }
    screen.say?.(`Jira didn't accept it: ${r.err}`)
    const next = await ask.select({
      message: 'What now?',
      choices: [
        { value: 'again', name: 'Try again' },
        { value: 'skip', name: 'Skip Jira for now', description: 'set it later in Settings › Jira' },
      ],
    })
    if (next === 'skip') return null
  }
}
