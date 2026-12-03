// What every service action returns, so the hub's footer, the tray's
// answer and the API's body all come from one value. `tone` is how it
// reads: ok went as asked, warn went but not as hoped (a prompt denied, a
// monitor already gone), bad failed, info did nothing and says why.
// `message` is '' when there is nothing worth saying (a double press).

export type Tone = 'ok' | 'warn' | 'bad' | 'info'
export type Result<T = unknown> = { isOk: boolean; tone: Tone; message: string; code?: string; data?: T }

export const ok = (message: string): Result => ({ isOk: true, tone: 'ok', message })
export const warn = (message: string, isOk = false): Result => ({ isOk, tone: 'warn', message })
export const bad = (message: string, code?: string): Result => ({ isOk: false, tone: 'bad', message, ...(code ? { code } : {}) })
export const info = (message: string, code?: string): Result => ({ isOk: false, tone: 'info', message, ...(code ? { code } : {}) })

// An action that asks first: the question to put, or why it won't.
export type Check = { question: string; refuse?: undefined } | { refuse: string; question?: undefined }
