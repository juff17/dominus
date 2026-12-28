const LEAST_FIELDS = 3

type Match = {
  file: string
  ruleId: string
  text: string
  metaVariables?: { single?: { NAME?: { text: string; range: { byteOffset: { start: number } } } } }
}

type Shape = { at: string; fields: string[] }

const inOrder = (text: string, by: string): string => text.split(by).sort().join(by)

function plain(field: string): string {
  let text = field
    .replace(/\s*[;,\n][;,\s]*/g, ';')
    .replace(/\s+/g, ' ')
    .replace(/[; ]*([{}()[\]<>|&:?=])/g, '$1')
    .replace(/([{([<|&:?=])[; ]+/g, '$1')
    .replace(/> /g, '>')
    .replace(/([:(<=[])\|/g, '$1')
    .replace(/'[^']*'(?:\|'[^']*')+/g, union => inOrder(union, '|'))
  for (let was = ''; was !== text; ) {
    was = text
    text = text.replace(/\{([^{}]*)\}/g, (_, body: string) => `\u0001${inOrder(body, ';')}\u0002`)
  }
  return text
}

export function sameTypes(json: string, tracked: Map<string, string>, ruleId: string): Map<string, number> {
  const shapes = new Map<string, Shape>()
  for (const m of JSON.parse(json || '[]') as Match[]) {
    const name = m.metaVariables?.single?.NAME
    const path = m.file.replace(/^\.\//, '')
    if (m.ruleId !== ruleId || !name || !tracked.has(path)) continue
    const key = `${path}:${name.range.byteOffset.start}`
    const shape = shapes.get(key) ?? { at: `${path} ${name.text}`, fields: [] }
    shape.fields.push(plain(m.text))
    shapes.set(key, shape)
  }
  const groups = new Map<string, string[]>()
  for (const { at, fields } of shapes.values()) {
    if (fields.length < LEAST_FIELDS) continue
    const key = fields.sort().join('\n')
    groups.set(key, [...(groups.get(key) ?? []), at])
  }
  const out = new Map<string, number>()
  for (const group of groups.values()) {
    group.sort()
    for (const [i, a] of group.entries()) {
      for (const b of group.slice(i + 1)) out.set(`${a} = ${b}`, (out.get(`${a} = ${b}`) ?? 0) + 1)
    }
  }
  return out
}
