export type Parsed<T> = { ok: true; value: T } | { ok: false; err: unknown }

function attempt<T>(read: () => T): Parsed<T> {
  try {
    return { ok: true, value: read() }
  } catch (err) {
    return { ok: false, err }
  }
}

export const parseJson = (text: string): Parsed<unknown> => attempt(() => JSON.parse(text))
export const decodePart = (text: string): Parsed<string> => attempt(() => decodeURIComponent(text))
