export type Tone = 'ok' | 'warn' | 'bad' | 'info'
export type Result<T = unknown> = { isOk: boolean; tone: Tone; message: string; code?: string; data?: T }

export const ok = (message: string): Result => ({ isOk: true, tone: 'ok', message })
export const warn = (message: string, isOk = false): Result => ({ isOk, tone: 'warn', message })
export const bad = (message: string, code?: string): Result => ({ isOk: false, tone: 'bad', message, ...(code ? { code } : {}) })
export const info = (message: string, code?: string): Result => ({ isOk: false, tone: 'info', message, ...(code ? { code } : {}) })

export type Check = { question: string; refuse?: undefined } | { refuse: string; question?: undefined }
