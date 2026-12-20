export const Scope = { Both: 'both', Review: 'review', Test: 'test' } as const
export type Scope = (typeof Scope)[keyof typeof Scope]
export const SCOPES: readonly Scope[] = Object.values(Scope)

export const isScope = (v: unknown): v is Scope => typeof v === 'string' && (SCOPES as readonly string[]).includes(v)

export const isTesting = (scope: Scope): boolean => scope !== Scope.Review

export const scopeFlag = (scope: Scope): string => (scope === Scope.Review ? ' --review-only' : scope === Scope.Test ? ' --test-only' : '')
