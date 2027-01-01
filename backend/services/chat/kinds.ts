export const ItemKind = { You: 'you', Agent: 'agent', Tool: 'tool', Notice: 'notice' } as const
export const ToolState = { Running: 'running', Done: 'done', Failed: 'failed' } as const
export const SubagentState = { Working: 'working', Waiting: 'waiting', Done: 'done', Failed: 'failed', Stopped: 'stopped' } as const
export type SubagentState = (typeof SubagentState)[keyof typeof SubagentState]
export const isUnfinished = (s: SubagentState): boolean => s === SubagentState.Working || s === SubagentState.Waiting
export const TaskState = { Todo: 'todo', Doing: 'doing', Done: 'done' } as const
export type TaskState = (typeof TaskState)[keyof typeof TaskState]
