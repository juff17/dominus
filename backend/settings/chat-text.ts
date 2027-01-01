export const ChatText = { Default: 'default', Medium: 'medium', Large: 'large' } as const
export type ChatText = (typeof ChatText)[keyof typeof ChatText]
