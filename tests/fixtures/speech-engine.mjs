/** @param {unknown} m */
const say = m => process.send?.(m)

process.on('disconnect', () => process.exit(0))
process.on('message', m => {
  const { id, pcm } = /** @type {{ id: number, pcm: Uint8Array }} */ (m)
  if (pcm[0] === 7) return say({ id, err: 'the fake engine broke' })
  const secs = pcm.length / 32_000
  say({ id, text: `open a work tree ${'and again '.repeat(Math.floor(secs / 2))}`.trim() })
})
say({ isReady: true, ms: 1 })
