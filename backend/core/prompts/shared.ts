// Sentences more than one kind of agent gets. Each agent's prompt puts its
// own together from these and its own file beside this one.

// A skill like ticket-implement makes its own worktree, and EnterWorktree
// can't nest one in another, so the agent leaves that to the skill.
export const OWN_WORKTREE =
  'Before anything else, make your own worktree with the EnterWorktree tool and do all the work in it. Name it for the task in a few kebab-case words, starting with the ticket key (like ENG-123) when the task gives a ticket. If a skill you run makes its own worktree, let it do so instead.'

// For an agent whose worktree the hub made before it started (a sandboxed
// one asked for its own worktree in Dominus's checkout, services/agents.ts).
export const MADE_WORKTREE = 'You start in your own worktree, made for this task: do all the work in it, and make no other.'

// For a ticket agent the hub started in the worktree of the ticket's
// existing branch (services/tickets), so it carries on rather than starts over.
export const FOUND_WORKTREE =
  "You start in the worktree of this ticket's existing branch, which I found: carry on from the work already on it, do all the work there, and make no other."

// Excluded commands match only when nothing is chained to them, and the
// sandbox's placeholders at the worktree root make git add -A fail.
// Throwaway scripts stay out of what gets staged. A push or a new PR goes
// out under the user's name, so the hub runs it once they approve.
export const SANDBOX =
  "Your shell commands run in a sandbox. Run gh, glab, docker and git fetch and pull as single commands, with nothing chained, piped or redirected, or they run without the user's login and network. Never push or open a PR or MR yourself: propose it with the dominus MCP tools (propose_open for a new PR or MR, propose_push for one already open), and the hub runs it once I approve. Stage with git add -u or by folder: git add -A and git add . fail here. Write any script you make only to try something out in your scratchpad directory, never in the repo, so it isn't committed."

// For a read-only agent (agents/read-only.ts), in place of SANDBOX: the
// sandbox is the same, but there's nothing to commit or push.
export const READ_ONLY =
  "You are read-only: your shell commands run in a sandbox that can't write the repo, and editing files, committing and pushing are denied, so don't try. Run gh, glab and git fetch as single commands, with nothing chained, piped or redirected, or they run without the user's login and network. Post nothing yourself: propose each comment with the dominus MCP tools, and the hub posts it once I approve. Write any script you make only in your scratchpad directory."

// `list` names each image, like "[Image #1] is /path/a.png". One line: a tab
// agent's command is typed into a shell, where a newline would run it early.
export const images = (list: string): string => `The prompt has images attached: ${list}. Read each one with the Read tool before you start.`
