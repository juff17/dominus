export type Secret = { name: string; value: string }
type Form = { text: string; name: string }

const latin = (text: string): string => Buffer.from(text, 'utf8').toString('latin1')
const base64 = (text: string): string[] => [Buffer.from(text, 'utf8').toString('base64'), Buffer.from(text, 'utf8').toString('base64url')]

function formsOf(secrets: readonly Secret[], plain: readonly string[]): Form[] {
  const forms = secrets.flatMap(({ name, value }) =>
    [
      value,
      encodeURIComponent(value),
      new URLSearchParams({ v: value }).toString().slice(2),
      JSON.stringify(value).slice(1, -1),
      ...base64(value),
      ...base64(`${value}\n`),
      ...[...plain, ''].flatMap(user => base64(`${user}:${value}`)),
    ].map(text => ({ text: latin(text.replace(/=+$/, '')), name })),
  )
  const seen = new Set<string>()
  return forms
    .filter(f => f.text && !seen.has(f.text) && seen.add(f.text))
    .sort((a, b) => b.text.length - a.text.length)
}

type Redactor = { push: (chunk: Buffer) => Buffer; end: () => Buffer }

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

export function redactor(secrets: readonly Secret[], plain: readonly string[] = []): Redactor {
  const forms = formsOf(secrets, plain)
  if (!forms.length) return { push: chunk => chunk, end: () => Buffer.alloc(0) }
  const longest = forms[0].text.length
  const names = new Map(forms.map(f => [f.text, f.name]))
  const any = new RegExp(forms.map(f => escaped(f.text)).join('|'), 'g')
  const unfinishedFrom = (text: string, from: number): number => {
    for (let at = Math.max(from, text.length - longest + 1); at < text.length; at++) {
      const tail = text.slice(at)
      if (forms.some(f => f.text.length > tail.length && f.text.startsWith(tail))) return at
    }
    return text.length
  }
  let held = ''
  return {
    push: chunk => {
      const text = held + chunk.toString('latin1')
      let out = ''
      let from = 0
      for (;;) {
        const unfinished = unfinishedFrom(text, from)
        any.lastIndex = from
        const hit = any.exec(text)
        if (!hit || hit.index >= unfinished) {
          held = text.slice(unfinished)
          return Buffer.from(out + text.slice(from, unfinished), 'latin1')
        }
        out += `${text.slice(from, hit.index)}<${names.get(hit[0])}>`
        from = hit.index + hit[0].length
      }
    },
    end: () => {
      const rest = held.replace(any, found => `<${names.get(found)}>`)
      held = ''
      return Buffer.from(rest, 'latin1')
    },
  }
}
