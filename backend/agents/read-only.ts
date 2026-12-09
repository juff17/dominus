// A read-only agent: one that reviews and proposes, and may not change the
// code it reads. Its prompt says so, but the rules here are what hold it:
// they go on top of the sandbox's (shared-settings.ts agentSettings), so the
// agent can't write files, commit or push even when told to.
//
// Three layers. The file tools are denied outright. Bash runs in the
// sandbox with the repo it reads closed to writes, so no shell trick edits
// a file or commits (a commit writes .git). What the sandbox lets out
// unsandboxed is cut to the CLIs' reads: git push, git pull and docker run
// in the sandbox like any command, and the gh and glab commands that change
// a PR, an MR or a repo are denied, as are their API calls with a method or
// fields. Comments still reach the PR, only through Approvals.

import type { ClaudeSettings } from './shared-settings.ts'

// Run outside the sandbox for everyone else; a read-only agent runs them
// inside, where they can't write the repo or reach your credentials.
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

// What the read-only agent may run without asking that the others may not:
// nothing. These allows are dropped, so no deny is undone by an allow.
const WRITE_ALLOWS = /^(Edit|Write|MultiEdit|NotebookEdit)(\(|$)|^Bash\((git (commit|push)|gh pr create|glab mr create)\b/

type Sandbox = { excludedCommands?: string[]; filesystem?: { denyWrite?: string[] } & Record<string, unknown> } & Record<string, unknown>

// `settings` already holds the sandbox's rules (withSandbox); `closed` is
// what the agent mustn't write: the clone it reads, its worktree in it.
export function withReadOnly(settings: ClaudeSettings, closed: readonly string[]): ClaudeSettings {
  const p = settings.permissions ?? {}
  const sandbox = (settings.sandbox ?? {}) as Sandbox
  const fs = sandbox.filesystem ?? {}
  return {
    ...settings,
    sandbox: {
      ...sandbox,
      enabled: true,
      allowUnsandboxedCommands: false,
      excludedCommands: (sandbox.excludedCommands ?? []).filter(c => !SANDBOXED_AGAIN.includes(c)),
      filesystem: { ...fs, denyWrite: [...new Set([...(fs.denyWrite ?? []), ...closed])] },
    },
    permissions: {
      ...p,
      allow: (p.allow ?? []).filter(r => !WRITE_ALLOWS.test(r)),
      deny: [...new Set([...(p.deny ?? []), ...READ_ONLY_DENY])],
    },
    env: { ...settings.env, DOMINUS_READ_ONLY: '1' },
  }
}
