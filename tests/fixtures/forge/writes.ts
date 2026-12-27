import shapes from './shapes.json' with { type: 'json' }

export const FLAGS = ['--hostname', '-X', '-f', '-F', '-H', '--input']

type Write = { method: string; path: string; fields: string[] }

export function writeProblem(cli: string, method: string, path: string, fields: readonly string[]): string {
  const known: Write[] = (shapes.writes as Record<string, Write[]>)[cli] ?? []
  const write = known.find(w => w.method === method && new RegExp(w.path).test(path))
  if (!write) return `${method} ${path} is no write in tests/fixtures/forge/shapes.json`
  const wrong = [...fields.filter(f => !write.fields.includes(f)), ...write.fields.filter(f => !fields.includes(f)).map(f => `no ${f}`)]
  return wrong.length ? `${method} ${path}: ${wrong.join(', ')}` : ''
}
