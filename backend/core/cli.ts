export const Cli = { Gh: 'gh', Glab: 'glab' } as const
export type Cli = (typeof Cli)[keyof typeof Cli]

export const CLI_DEFAULT_HOST: Record<Cli, string> = { gh: 'github.com', glab: 'gitlab.com' }

export function loginCommand(cli: Cli, host: string): string {
  const base = cli === Cli.Gh ? 'gh auth login' : 'glab auth login --use-keyring'
  return !host || host === CLI_DEFAULT_HOST[cli] ? base : `${base} --hostname ${host}`
}
