export const Tone = { Ok: 'ok', Warn: 'warn', Bad: 'bad', Info: 'info' } as const
export type Tone = (typeof Tone)[keyof typeof Tone]
export type Result<T = unknown> = { isOk: boolean; tone: Tone; message: string; code?: string; data?: T }

export const ok = (message: string): Result => ({ isOk: true, tone: Tone.Ok, message })
export const warn = (message: string, isOk = false): Result => ({ isOk, tone: Tone.Warn, message })
export const bad = (message: string, code?: string): Result => ({ isOk: false, tone: Tone.Bad, message, ...(code ? { code } : {}) })
export const info = (message: string, code?: string): Result => ({ isOk: false, tone: Tone.Info, message, ...(code ? { code } : {}) })

export type Check = { question: string; refuse?: undefined } | { refuse: string; question?: undefined }
