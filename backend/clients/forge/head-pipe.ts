export type PrHead = { sha?: string; pipeline?: number }

export const isHeadPipe = ({ sha, pipeline }: PrHead, pipe: { id: number; sha?: string }): boolean => !!sha && (pipe.sha === sha || pipe.id === pipeline)
