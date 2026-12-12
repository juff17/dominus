export type Handoff = { id: string; about: string; worktree: boolean }

export function todoHandoff({ id, about, worktree }: Handoff): string[] {
  const lines = [`Work on todo ${id} from my todo list, ${about}.`]
  if (worktree) {
    lines.push(`End the worktree's name with the todo's id, ${id}.`)
    lines.push('When the work is ready, commit it in the worktree.')
  }
  lines.push(`Once it's finished, mark it done with the dominus MCP tool finish_todo, ids ["${id}"].`)
  return lines
}
