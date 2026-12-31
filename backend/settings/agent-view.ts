export const AgentView = { Chat: 'chat', Terminal: 'terminal' } as const
export type AgentView = (typeof AgentView)[keyof typeof AgentView]
