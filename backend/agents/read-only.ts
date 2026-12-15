import type { ClaudeSettings } from './shared-settings.ts'

const SANDBOXED_AGAIN = ['docker *', 'git pull *', 'git push *']

export const READ_ONLY_DENY = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Bash(git commit*)',
  'Bash(git push*)',
  'Bash(git pull*)',
  'Bash(git merge*)',
  'Bash(git rebase*)',
  'Bash(git reset*)',
  'Bash(git checkout*)',
  'Bash(git switch*)',
  'Bash(git restore*)',
  'Bash(git apply*)',
  'Bash(git am*)',
  'Bash(git cherry-pick*)',
  'Bash(git revert*)',
  'Bash(git stash*)',
  'Bash(git worktree*)',
  'Bash(gh pr checkout*)',
  'Bash(gh pr create*)',
  'Bash(gh pr merge*)',
  'Bash(gh pr close*)',
  'Bash(gh pr reopen*)',
  'Bash(gh pr edit*)',
  'Bash(gh pr comment*)',
  'Bash(gh pr review*)',
  'Bash(gh pr ready*)',
  'Bash(gh pr update-branch*)',
  'Bash(gh repo clone*)',
  'Bash(gh repo fork*)',
  'Bash(gh repo sync*)',
  'Bash(gh api *-X*)',
  'Bash(gh api *--method*)',
  'Bash(gh api *-f *)',
  'Bash(gh api *-F *)',
  'Bash(gh api *--field*)',
  'Bash(gh api *--raw-field*)',
  'Bash(gh api *--input*)',
  'Bash(glab mr checkout*)',
  'Bash(glab mr create*)',
  'Bash(glab mr merge*)',
  'Bash(glab mr close*)',
  'Bash(glab mr reopen*)',
  'Bash(glab mr update*)',
  'Bash(glab mr note*)',
  'Bash(glab mr approve*)',
  'Bash(glab mr revoke*)',
  'Bash(glab mr rebase*)',
  'Bash(glab repo clone*)',
  'Bash(glab repo fork*)',
  'Bash(glab api *-X*)',
  'Bash(glab api *--method*)',
  'Bash(glab api *-f *)',
  'Bash(glab api *-F *)',
  'Bash(glab api *--field*)',
  'Bash(glab api *--raw-field*)',
  'Bash(glab api *--input*)',
  'mcp__github__*',
  'mcp__gitlab__*',
]

const WRITE_ALLOWS = /^(Edit|Write|MultiEdit|NotebookEdit)(\(|$)|^Bash\((git (commit|push)|gh pr create|glab mr create)\b/

type Sandbox = { excludedCommands?: string[]; filesystem?: { denyWrite?: string[] } & Record<string, unknown> } & Record<string, unknown>

export function withoutWrites(settings: ClaudeSettings): ClaudeSettings {
  const p = settings.permissions ?? {}
  return {
    ...settings,
    permissions: {
      ...p,
      allow: (p.allow ?? []).filter(r => !WRITE_ALLOWS.test(r)),
      deny: [...new Set([...(p.deny ?? []), ...READ_ONLY_DENY])],
    },
    env: { ...settings.env, DOMINUS_READ_ONLY: '1' },
  }
}

export function withReadOnly(settings: ClaudeSettings, closed: readonly string[]): ClaudeSettings {
  const s = withoutWrites(settings)
  const sandbox = (s.sandbox ?? {}) as Sandbox
  const fs = sandbox.filesystem ?? {}
  return {
    ...s,
    sandbox: {
      ...sandbox,
      enabled: true,
      allowUnsandboxedCommands: false,
      excludedCommands: (sandbox.excludedCommands ?? []).filter(c => !SANDBOXED_AGAIN.includes(c)),
      filesystem: { ...fs, denyWrite: [...new Set([...(fs.denyWrite ?? []), ...closed])] },
    },
  }
}
