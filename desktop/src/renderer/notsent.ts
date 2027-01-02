export class MaybeSent extends Error {}

const NEVER_ARRIVED = /^connect (ENOENT|ECONNREFUSED)\b/

export function sendProblem(status: number, isTyped: boolean, message: string): Error {
  const isRefused = (status === 200 && !isTyped) || (status >= 400 && status < 500) || status === 503 || (status === 0 && NEVER_ARRIVED.test(message))
  return isRefused ? new Error(message) : new MaybeSent(message)
}
