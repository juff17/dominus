import { type Merge, mergeLine } from './merge.ts'

export const handoffRules = (id: string, worktree: boolean, merge: Merge): string[] =>
  worktree ? [`End the worktree's name with the todo's id, ${id}.`, mergeLine(merge)] : []

export const handoffNote = (id: string, about: string): string =>
  `This is todo ${id} from my todo list, ${about}. Once it's finished, mark it done with the dominus MCP tool finish_todo, ids ["${id}"].`
