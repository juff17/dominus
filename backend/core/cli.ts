// No imports: the desktop renderer bundles this through settings/scopes.ts for the browser, where node:* modules don't resolve.
export type Cli = 'gh' | 'glab'

export const CLI_DEFAULT_HOST: Record<Cli, string> = { gh: 'github.com', glab: 'gitlab.com' }

export function loginCommand(cli: Cli, host: string): string {
  const base = cli === 'gh' ? 'gh auth login' : 'glab auth login --use-keyring'
  return !host || host === CLI_DEFAULT_HOST[cli] ? base : `${base} --hostname ${host}`
}
