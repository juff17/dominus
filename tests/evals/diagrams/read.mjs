const DRAWS = /^mcp__diagram-pane__show/

const parsed = out =>
  out.split('\n').flatMap(line => {
    try {
      return line.trim() ? [JSON.parse(line)] : []
    } catch {
      return []
    }
  })

const textOf = content => (Array.isArray(content) ? content.map(c => c.text ?? '').join('\n') : String(content ?? ''))
const blocksOf = event => (Array.isArray(event.message?.content) ? event.message.content : [])
const secondsIn = ms => Math.round(ms / 100) / 10

export function problemsIn(text, isError) {
  const layout = text.match(/found (\d+) problem/)
  return layout ? Number(layout[1]) : isError ? 1 : 0
}

export function readRun(out) {
  const events = parsed(out)
  const requests = events.filter(e => e.type === 'system' && e.subtype === 'status' && e.status === 'requesting').map(e => Date.parse(e.written_at))
  const start = requests[0]
  const calls = []
  let tokens = 0
  let shownAt = 0
  for (const e of events) {
    if (shownAt) break
    if (e.type === 'stream_event' && e.event.type === 'message_delta') tokens += e.event.usage?.output_tokens ?? 0
    if (e.type === 'assistant') for (const b of blocksOf(e)) if (b.type === 'tool_use') calls.push({ id: b.id, name: b.name, input: b.input })
    if (e.type !== 'user') continue
    for (const b of blocksOf(e)) {
      if (b.type !== 'tool_result') continue
      const call = calls.find(c => c.id === b.tool_use_id)
      if (!call) continue
      call.end = Date.parse(e.timestamp)
      call.isError = b.is_error === true
      call.text = textOf(b.content)
      if (DRAWS.test(call.name) && !call.isError) shownAt = call.end
    }
  }
  const draws = calls.filter(c => DRAWS.test(c.name))
  const first = draws[0]
  const wrote = first ? requests.filter(t => t < first.end).at(-1) : undefined
  const end = events.find(e => e.type === 'result')
  return {
    model: events.find(e => e.type === 'system' && e.subtype === 'init')?.model ?? '',
    shown: shownAt > 0,
    tool: draws.at(-1)?.name.replace('mcp__diagram-pane__', '') ?? '',
    seconds: shownAt ? secondsIn(shownAt - start) : null,
    readSeconds: shownAt ? secondsIn(wrote - start) : null,
    firstSeconds: shownAt ? secondsIn(first.end - wrote) : null,
    retrySeconds: shownAt ? secondsIn(shownAt - first.end) : null,
    tokens,
    attempts: draws.length,
    problems: draws.map(d => problemsIn(d.text ?? '', d.isError === true)),
    isForced: draws.at(-1)?.input.force === true,
    said: String(end?.result ?? '').slice(0, 300),
  }
}

export const pictureOf = names => names.filter(n => /^\d+-\w+\.png$/.test(n)).sort()[0]

export function scoreOf(out) {
  const said = String(JSON.parse(out).result)
  const { faults, correct, readable, clean } = JSON.parse(said.slice(said.indexOf('{'), said.lastIndexOf('}') + 1))
  for (const [name, value, most] of [['correct', correct, 4], ['readable', readable, 3], ['clean', clean, 3]])
    if (!Number.isInteger(value) || value < 0 || value > most) throw new Error(`the judge gave ${name} ${value}`)
  return { quality: correct + readable + clean, correct, readable, clean, faults }
}
