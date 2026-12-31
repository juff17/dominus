export async function within(ms: number, work: Promise<unknown>): Promise<boolean> {
  const { promise: isUp, resolve } = Promise.withResolvers<boolean>()
  const limit = setTimeout(resolve, ms, false)
  try {
    return await Promise.race([isUp, work.then(() => true)])
  } finally {
    clearTimeout(limit)
  }
}
