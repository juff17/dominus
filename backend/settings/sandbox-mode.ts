export const SandboxMode = { Each: 'each', All: 'all', None: 'none' } as const
export type SandboxMode = (typeof SandboxMode)[keyof typeof SandboxMode]
