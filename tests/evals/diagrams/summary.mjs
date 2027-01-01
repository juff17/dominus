export function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (!sorted.length) return 0
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) * 50) / 100
}

const sum = values => values.reduce((a, b) => a + b, 0)
const mean = values => (values.length ? (sum(values) / values.length).toFixed(1) : '0')

function rowOf(name, rows) {
  const shown = rows.filter(r => r.shown)
  const of = key => median(shown.map(r => r[key]))
  const tries = rows.flatMap(r => r.problems)
  const scored = rows.map(r => r.quality).filter(q => q !== null)
  return [name, `${shown.length}/${rows.length}`, of('seconds'), of('readSeconds'), of('firstSeconds'), of('retrySeconds'), of('tokens'), of('attempts'), mean(tries), median(scored), mean(scored)]
}

const HEAD = ['', 'Shown', 'Seconds', 'Reading', 'First draw', 'Retries', 'Output tokens', 'Tries', 'Problems a try', 'Quality', 'Mean quality']

export function tableOf({ rows }) {
  const modes = [...new Set(rows.map(r => r.mode))]
  const lines = modes.flatMap(mode => {
    const mine = rows.filter(r => r.mode === mode)
    const requests = [...new Set(mine.map(r => r.request))]
    return [rowOf(`**${mode}, all**`, mine), ...requests.map(id => rowOf(`${mode}, ${id}`, mine.filter(r => r.request === id)))]
  })
  const unscored = rows.filter(r => r.quality === null).length
  const strays = rows.filter(r => r.shown && r.tool && (r.tool === 'show') !== (r.mode === 'mermaid')).length
  const notes = [...(unscored ? [`${unscored} not scored: the judge failed`] : []), ...(strays ? [`${strays} drawn in the other mode`] : [])]
  return [...[HEAD, HEAD.map(() => '---'), ...lines].map(cells => `| ${cells.join(' | ')} |`), ...notes].join('\n')
}
