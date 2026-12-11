import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'diagram-pane',
  component: 'Pane',
  requestId: 'diagram',
  props: {
    title: 'Diagram',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

const crc32 = (bytes: Uint8Array) => {
  let crc = ~0
  for (const byte of bytes) {
    crc ^= byte
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

const pngHeader = (width: number, height: number) => {
  const bytes = new Uint8Array(33)
  const view = new DataView(bytes.buffer)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  view.setUint32(16, width)
  view.setUint32(20, height)
  bytes.set([8, 6, 0, 0, 0], 24)
  view.setUint32(29, crc32(bytes.subarray(12, 29)))
  return bytes.toBase64()
}

const ok = (stdout = '') => ({
  value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const SCRATCH = '/tmp/diagram-pane.test'
const RELEASE_ELECTRON = '/home/test/.local/share/dominus/current/desktop/electron/electron'
const CHECKOUT_ELECTRON = '/home/test/.local/share/dominus/current/desktop/node_modules/electron/dist/electron'
const isDraw = (argv: string[], kind?: 'mermaid' | 'svg') => argv[0] === 'env' && argv[5]?.endsWith('/render/draw.mjs') === true && (!kind || argv[6] === kind)

const fakeRenders = (
  on: On,
  {
    store = {},
    exitCode = (_: string[]) => 0,
    cached = true,
    tmux = false,
    job = false,
    files = {},
    listed = [],
    closes = {},
    jobs = [],
    png = [720, 860],
    svgOut = '{"width":1600,"height":900,"problems":[]}',
    electron = [RELEASE_ELECTRON],
  }: {
    store?: Record<string, unknown>
    exitCode?: (argv: string[]) => number
    cached?: boolean
    tmux?: boolean
    job?: boolean
    files?: Record<string, string>
    listed?: string[]
    closes?: Record<string, string[]>
    jobs?: string[]
    png?: [number, number]
    svgOut?: string
    electron?: string[]
  } = {},
) => {
  const ran: string[][] = []
  const reads: string[] = []
  const written: Record<string, string> = {}
  let opens = 0
  let session = 'sess-1'
  mock.store(on, store)
  const clock = mock.clock(on)
  mock.env(on, {
    HOME: '/home/test',
    ...(tmux ? { TMUX: '/tmp/tmux-1000/ghostty,123,0', TMUX_PANE: '%5' } : {}),
    ...(job ? { CLAUDE_JOB_DIR: '/home/test/.claude/jobs/ab12cd34' } : {}),
  })
  on('fs.list', (_, e) => {
    if (e.path.endsWith('.closed') && !(e.path in closes)) return { deny: 'ENOENT: no such file' }
    const names = e.path.endsWith('.closed') ? closes[e.path]! : listed
    return { value: names.map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }
  })
  on('fs.exists', (_, e) => ({ value: jobs.some(j => e.path === `/home/test/.claude/jobs/${j}`) }))
  on('session.id', () => ({ value: session }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    if (e.argv[0] === 'mv' && e.argv[2]! in written) written[e.argv[3]!] = written[e.argv[2]!]!
    const out =
      e.argv[0] === 'mktemp' || (e.argv[0] === 'sh' && e.argv[2]?.includes('mktemp'))
        ? `${SCRATCH}\n`
        : e.argv[0] === 'stat'
          ? '64769:1234\n'
        : e.argv[1] === '+show-config'
          ? 'background = #282c34\nforeground = #ffffff\n'
          : isDraw(e.argv, 'svg')
            ? svgOut
            : ''
    const result = ok(out)
    const code = exitCode([...e.argv])
    if (code === 0) return result
    const stderr = 'Error: Parse error on line 2:\nExpecting NODE\n    at foo (bar.js:1:1)'
    return { value: { ...result.value, exitCode: code, stderr } }
  })
  on('fs.write', (_, e) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  on('fs.read', (_, e) => {
    reads.push(e.path)
    if (e.path in files) return { value: files[e.path]! }
    return { value: { base64: pngHeader(...png) } }
  })
  on('fs.stat', (_, e) => {
    if (e.path.includes('/dominus/current/')) {
      if (!electron.includes(e.path)) return { deny: 'ENOENT: no such file' }
      return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }
    }
    if (!cached) return { deny: 'ENOENT: no such file' }
    return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }
  })
  on('ui.open', () => {
    opens++
    return { value: { isPlaced: true } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: session }))
  return {
    clock,
    ran,
    reads,
    written,
    opens: () => opens,
    setSession: (id: string) => {
      session = id
    },
  }
}

const show = ($: Engine, title: string) =>
  $.tool.call({ tool: 'mcp__diagram-pane__show', title, mermaid: 'flowchart TD\n A-->B' })

const SVG = '<svg viewBox="0 0 400 200"><rect width="400" height="200"/></svg>'
const showSvg = ($: Engine, title: string, force?: boolean) =>
  $.tool.call({ tool: 'mcp__diagram-pane__show_svg', title, svg: SVG, ...(force === undefined ? {} : { force }) })
const drawOf = (ran: string[][], kind: 'mermaid' | 'svg') => ran.find(argv => isDraw(argv, kind))
const svgRender = (ran: string[][]) => drawOf(ran, 'svg')
const keptAs = (ran: string[][], from: string) => ran.find(argv => argv[0] === 'mv' && argv[2] === from)?.[3]
const CACHE = '/home/test/.cache/claude-diagram-pane'

test('the pane starts empty', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Ask for a diagram/ })).toBeDefined()
  await ui.unmount()
})

test('a rendered diagram shows as an image sized to its aspect ratio', async ($, on) => {
  const { ran } = fakeRenders(on)

  const call = await show($, 'Loop')
  expect(call.deny).toBeUndefined()
  const draw = drawOf(ran, 'mermaid')
  const drawn = draw?.[8]
  expect(drawn).toBe(`${SCRATCH}/diagram.png`)
  expect(keptAs(ran, drawn!)).toMatch(/^\/home\/test\/\.cache\/claude-diagram-pane\/.+\.png$/)
  expect(ran).toContainEqual(['rm', '-rf', SCRATCH])
  expect(ran.find(argv => argv[0] === 'sh' && argv[2]?.includes('mktemp'))?.[4]).toBe('/home/test/.local/share/claude-diagram-pane/tmp')

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const image = await ui.find({ type: 'Image' })
  expect(image?.props.columns).toBe(41)
  expect(image?.props.rows).toBe(24)
  expect(image?.props.source).toEqual({ png: pngHeader(720, 860) })
  expect(await ui.find({ type: 'Text', text: / Loop / })).toBeDefined()
  await ui.unmount()
})

test('a parse error goes back to the model', async ($, on) => {
  fakeRenders(on, { exitCode: argv => (isDraw(argv, 'mermaid') ? 1 : 0) })

  const call = await show($, 'Bad')
  expect(call.deny).toContain('Parse error on line 2')
  expect(call.deny).not.toContain('at foo')
})

test('zooming grows the image inside a fixed viewport without new bytes', async ($, on) => {
  const { reads } = fakeRenders(on)

  await show($, 'Loop')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const before = reads.length
  expect((await ui.find({ type: 'Image' }))?.props.columns).toBe(41)

  await ui.press({ key: 'in' })
  await ui.press({ key: 'in' })
  expect((await ui.find({ type: 'Image' }))?.props.columns).toBe(51)
  expect(await ui.find({ type: 'Text', text: /1\.3x/ })).toBeDefined()
  expect(reads.length).toBe(before)

  await ui.press({ key: 'reset' })
  expect((await ui.find({ type: 'Image' }))?.props.columns).toBe(41)
  await ui.unmount()
})

test('each diagram gets a tab that selects it', async ($, on) => {
  fakeRenders(on)

  for (const title of ['First', 'Second', 'Third']) await show($, title)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const key of ['tab-0', 'tab-1', 'tab-2']) expect(await ui.find({ type: 'Button', key })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'tab-3' })).toBeUndefined()
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('Third')

  await ui.press({ key: 'tab-0' })
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('First')
  await ui.unmount()
})

const saved = (id: string, opened: number) => ({
  id,
  title: `Saved ${id}`,
  mermaid: 'flowchart TD\n A-->B',
  file: `/home/test/.cache/claude-diagram-pane/${id}.png`,
  width: 720,
  height: 860,
  opened,
})

const sessions = (tabs: Record<string, ReturnType<typeof saved>[]>, current = 0) => ({
  sessions: Object.fromEntries(Object.entries(tabs).map(([id, diagrams]) => [id, { diagrams, current, used: 1 }])),
})

test('a resumed session gets its own tabs back with the same one open', async ($, on) => {
  fakeRenders(on, { store: sessions({ 'sess-1': [saved('a', 1), saved('b', 2)], other: [saved('c', 3)] }) })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'tab-1' })).toBeDefined()
  expect((await ui.find({ type: 'Image' }))?.props.alt).toBe('Saved a')
  await ui.unmount()
})

test('a PNG gone from the cache is drawn again from its source', async ($, on) => {
  const { ran, clock } = fakeRenders(on, { store: sessions({ 'sess-1': [saved('a', 1)] }), cached: false })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /drawing it again/ })).toBeDefined()
  await clock.advance(1)
  expect(keptAs(ran, drawOf(ran, 'mermaid')![8]!)).toBe(`${CACHE}/a.png`)
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()
})

test('a PNG that can’t be drawn again says why, and can be tried again', async ($, on) => {
  const { ran, clock } = fakeRenders(on, {
    store: sessions({ 'sess-1': [saved('a', 1)] }),
    cached: false,
    exitCode: argv => (isDraw(argv, 'mermaid') ? 1 : 0),
  })
  const tries = () => ran.filter(argv => isDraw(argv, 'mermaid')).length

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.advance(1)
  expect(await ui.find({ type: 'Text', text: /Couldn't draw it again/ })).toBeDefined()
  expect(tries()).toBe(1)
  await ui.press({ key: 'redraw' })
  await clock.advance(1)
  expect(tries()).toBe(2)
  await ui.unmount()
})

test('tabs saved the old way, all sessions under one key, still come back to each session', async ($, on) => {
  const { setSession } = fakeRenders(on, { store: sessions({ other: [saved('c', 3)] }) })
  const shownTitle = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const alt = (await ui.find({ type: 'Image' }))?.props.alt
    await ui.unmount()
    return alt
  }

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Mine')
  setSession('other')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await shownTitle()).toBe('Saved c')
  setSession('sess-1')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(await shownTitle()).toBe('Mine')
})

test('past 50 diagrams the least recently opened is deleted', async ($, on) => {
  const full = Array.from({ length: 50 }, (_, i) => saved(`d${i}`, i === 7 ? 0 : 100 + i))
  const { ran } = fakeRenders(on, { store: sessions({ 'sess-1': full }) })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'New')
  expect(ran).toContainEqual(['rm', '-f', '/home/test/.cache/claude-diagram-pane/d7.png'])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: / New / })).toBeDefined()
  await ui.unmount()
})

test('switching the transcript in view sends the picture again', async ($, on) => {
  fakeRenders(on)

  await show($, 'Loop')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const first = (await ui.find({ type: 'Image' }))?.key
  await ui.redraw({ ...PANE.props, view: { agentId: 'a1' } })
  await ui.redraw({ ...PANE.props, view: {} })
  const back = (await ui.find({ type: 'Image' }))?.key
  expect(back).not.toBe(first)

  await ui.press({ key: 'redraw' })
  expect((await ui.find({ type: 'Image' }))?.key).not.toBe(back)
  await ui.unmount()
})

test('the log view lists what happened', async ($, on) => {
  fakeRenders(on)

  await show($, 'Loop')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'log' })
  expect(await ui.find({ type: 'Text', text: /INFO diagram-pane: diagram rendered \{"title":"Loop","kind":"mermaid","width":720,"height":860,/ })).toBeDefined()
  await ui.press({ key: 'log' })
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()
})

test("with VIEWER 'ghostty' a diagram does not open the pane", async ($, on) => {
  const { opens } = fakeRenders(on)

  const call = await show($, 'Loop')
  expect(call.result).toContain("the Dominus app's Diagrams")
  expect(opens()).toBe(0)
})

test('a new session starts with no tabs, whatever other sessions saved', async ($, on) => {
  fakeRenders(on, { store: { ...sessions({ other: [saved('c', 3)] }), diagrams: [saved('old', 1)], current: 0 } })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Ask for a diagram/ })).toBeDefined()
  await ui.unmount()
})

const PANE_FILE = '/home/test/.cache/claude-diagram-pane/panes/ghostty-5.json'

test('in tmux the tabs go to a file for the pane, named for its session', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.parse(written[PANE_FILE]!)).toEqual({ session: 'sess-1', diagrams: [], current: 0, closes: 1 })
  await show($, 'Loop')
  const state = JSON.parse(written[PANE_FILE]!)
  expect(state.session).toBe('sess-1')
  expect(state.diagrams.map((d: { title: string }) => d.title)).toEqual(['Loop'])
})

test('a tab an older viewer closed stays closed', async ($, on) => {
  const files: Record<string, string> = {}
  const { written } = fakeRenders(on, { tmux: true, files })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'First')
  await show($, 'Second')
  const state = JSON.parse(written[PANE_FILE]!)
  files[PANE_FILE] = JSON.stringify({ ...state, diagrams: state.diagrams.slice(1), current: 0 })
  await show($, 'Third')
  const titles = JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)
  expect(titles).toEqual(['Second', 'Third'])
})

test('a tab dominusd asked to close goes on the next change, and the request with it', async ($, on) => {
  const closes: Record<string, string[]> = {}
  const { written, ran } = fakeRenders(on, { tmux: true, closes })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'First')
  await show($, 'Second')
  const first = JSON.parse(written[PANE_FILE]!).diagrams[0].id as string
  const dir = PANE_FILE.replace(/\.json$/, '.closed')
  const name = encodeURIComponent(first).replace(/\./g, '%2E')
  closes[dir] = [name]
  await show($, 'Third')
  const titles = JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)
  expect(titles).toEqual(['Second', 'Third'])
  const removed = ran.find(argv => argv[0] === 'sh' && argv[4] === dir)
  expect(removed?.slice(5)).toEqual(['64769:1234', name])
})

test('after a /clear the tabs start over, and the old session keeps its own', async ($, on) => {
  const { written, setSession } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Before')
  await $.session.end({ reason: 'clear' } as never)
  expect(JSON.parse(written[PANE_FILE]!).diagrams).toEqual([])
  setSession('sess-2')
  await show($, 'After')
  const titles = () => JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)
  expect(titles()).toEqual(['After'])

  setSession('sess-1')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(titles()).toEqual(['Before'])
})

test('when the session exits its pane file goes', async ($, on) => {
  const { ran } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(ran).toContainEqual(['rm', '-rf', PANE_FILE, PANE_FILE.replace(/\.json$/, '.closed')])
})

test('after a /clear the pane file names no session: the next one takes it, and removes it at exit', async ($, on) => {
  const { ran, written, setSession } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Before')
  await $.session.end({ reason: 'clear' } as never)
  expect(JSON.parse(written[PANE_FILE]!)).toMatchObject({ session: '', diagrams: [] })
  setSession('sess-2')
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(ran).toContainEqual(['rm', '-rf', PANE_FILE, PANE_FILE.replace(/\.json$/, '.closed')])
})

test('another session in the same pane with no tabs leaves the agent’s pane file alone', async ($, on) => {
  const agent = JSON.stringify({ session: 'agent-1', diagrams: [{ id: '1-a', title: 'Flow', file: `${CACHE}/1-a.png` }], current: 0, closes: 1 })
  const { ran, written } = fakeRenders(on, { tmux: true, files: { [PANE_FILE]: agent } })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(written[PANE_FILE]).toBeUndefined()
  expect(ran).not.toContainEqual(['rm', '-rf', PANE_FILE, PANE_FILE.replace(/\.json$/, '.closed')])
})

test('a session that drew nothing keeps no record to crowd out those that did', async ($, on) => {
  const store: Record<string, unknown> = {}
  fakeRenders(on, { store })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(Object.keys(store).filter(k => k.startsWith('session:'))).toEqual([])
})

const JOB_FILE = '/home/test/.cache/claude-diagram-pane/panes/job-ab12cd34.json'

test('a background job writes its tabs to a file named for the job', async ($, on) => {
  const { written } = fakeRenders(on, { job: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  const state = JSON.parse(written[JOB_FILE]!)
  expect(state.session).toBe('sess-1')
  expect(state.diagrams.map((d: { title: string }) => d.title)).toEqual(['Loop'])
})

test('the pane file is moved in whole, never written where it lies', async ($, on) => {
  const { ran } = fakeRenders(on, { job: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  expect(ran).toContainEqual(['mv', '-fT', `${SCRATCH}/pane.json`, JOB_FILE])
})

test('a job keeps its file when its session ends', async ($, on) => {
  const { ran } = fakeRenders(on, { job: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'other' } as never)
  expect(ran).not.toContainEqual(['rm', '-f', JOB_FILE])
})

test('a job drops the files of jobs that are gone, and no tab files', async ($, on) => {
  const listed = ['job-ab12cd34.json', 'job-old.json', 'ghostty-5.json']
  const { ran } = fakeRenders(on, { job: true, listed, jobs: ['ab12cd34'] })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const removed = ran.filter(argv => argv[0] === 'rm' && argv[2] !== SCRATCH).map(argv => argv[2])
  expect(removed).toEqual(['/home/test/.cache/claude-diagram-pane/panes/job-old.json'])
})

test('boxes are drawn without the neo look’s light drop shadow', async ($, on) => {
  const { written } = fakeRenders(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  const config = Object.entries(written).find(([path]) => path === `${SCRATCH}/config.json`)
  expect(JSON.parse(config![1]).themeVariables.dropShadow).toBe('none')
})

test('boxes are measured in the font their text is drawn in', async ($, on) => {
  const { written } = fakeRenders(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  const [, text] = Object.entries(written).find(([path]) => path === `${SCRATCH}/config.json`)!
  const config = JSON.parse(text)
  const drawn = config.themeVariables.fontFamily
  expect(drawn).toContain('monospace')
  expect(config.fontFamily).toBe(drawn)
  expect(config.sequence).toEqual({ actorFontFamily: drawn, noteFontFamily: drawn, messageFontFamily: drawn })
})

test('a PNG too big to show is shrunk with magick, else with convert', async ($, on) => {
  const { ran } = fakeRenders(on, { png: [4000, 3000], exitCode: argv => (argv[0] === 'magick' ? 127 : 0) })

  expect((await show($, 'Huge')).deny).toBeUndefined()
  const resizers = ran.filter(argv => argv.includes('-resize')).map(argv => argv[0])
  expect(resizers.slice(0, 2)).toEqual(['magick', 'convert'])
})

test('with no ImageMagick the diagram still shows, and the log says why', async ($, on) => {
  fakeRenders(on, { png: [4000, 3000], exitCode: argv => (['magick', 'convert'].includes(argv[0]!) ? 127 : 0) })

  expect((await show($, 'Huge')).deny).toBeUndefined()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'log' })
  expect(await ui.find({ type: 'Text', text: /WARN diagram-pane: resize failed/ })).toBeDefined()
  await ui.unmount()
})

test('a hand-drawn SVG is drawn by Dominus’s Electron and shows as a tab', async ($, on) => {
  const { ran, written } = fakeRenders(on)

  const call = await showSvg($, 'Hand drawn')
  expect(call.deny).toBeUndefined()
  const argv = svgRender(ran)
  expect(argv?.slice(0, 5)).toEqual(['env', '-u', 'ELECTRON_RUN_AS_NODE', RELEASE_ELECTRON, '--ozone-platform=headless'])
  expect(argv?.[7]).toBe(`${SCRATCH}/diagram.svg`)
  expect(written[argv![7]!]).toBe(SVG)
  expect(argv?.[8]).toBe(`${SCRATCH}/diagram.png`)
  const svgAt = keptAs(ran, argv![7]!)
  expect(svgAt).toMatch(/^\/home\/test\/\.cache\/claude-diagram-pane\/.+\.svg$/)
  expect(keptAs(ran, argv![8]!)).toBe(svgAt!.replace(/\.svg$/, '.png'))

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: / Hand drawn / })).toBeDefined()
  await ui.unmount()
})

test('layout problems go back to the model and nothing shows, unless it forces', async ($, on) => {
  const problems = ['"reads state" at 10,20 sits on a line: move it clear of the line', 'a line runs through the box "API" near 50,60: route it around']
  const { ran } = fakeRenders(on, { svgOut: JSON.stringify({ width: 1600, height: 900, problems }) })

  const call = await showSvg($, 'Crowded')
  expect(call.deny).toContain('found 2 problems')
  expect(call.deny).toContain('- "reads state" at 10,20 sits on a line')
  expect(ran.some(argv => argv[0] === 'rm' && argv.some(a => a.endsWith('.png')) && argv.some(a => a.endsWith('.svg')))).toBe(true)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  await ui.unmount()

  expect((await showSvg($, 'Crowded', true)).deny).toBeUndefined()
  const again = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await again.find({ type: 'Image' })).toBeDefined()
  await again.unmount()
})

test('an SVG that won’t render says why', async ($, on) => {
  fakeRenders(on, { exitCode: argv => (isDraw(argv, 'svg') ? 1 : 0) })

  const call = await showSvg($, 'Broken')
  expect(call.deny).toContain('The SVG failed to render')
  expect(call.deny).not.toContain('at foo')
})

test('an SVG diagram gone from the cache is drawn again from its SVG', async ($, on) => {
  const svgSaved = { ...saved('s', 1), mermaid: '', svg: SVG }
  const { ran, clock } = fakeRenders(on, { store: sessions({ 'sess-1': [svgSaved] }), cached: false })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await clock.advance(1)
  expect(keptAs(ran, svgRender(ran)![8]!)).toBe(`${CACHE}/s.png`)
  expect(drawOf(ran, 'mermaid')).toBeUndefined()
  expect(await ui.find({ type: 'Image' })).toBeDefined()
  await ui.unmount()
})

test('a release draws with the Electron it ships', async ($, on) => {
  const { ran } = fakeRenders(on, { electron: [RELEASE_ELECTRON, CHECKOUT_ELECTRON] })

  expect((await show($, 'Loop')).deny).toBeUndefined()
  const draw = drawOf(ran, 'mermaid')
  expect(draw?.[3]).toBe(RELEASE_ELECTRON)
  expect(draw?.[9]).toBe(`${SCRATCH}/config.json`)
})

test('a checkout draws with the Electron in desktop/node_modules', async ($, on) => {
  const { ran } = fakeRenders(on, { electron: [CHECKOUT_ELECTRON] })

  expect((await show($, 'Loop')).deny).toBeUndefined()
  expect(drawOf(ran, 'mermaid')?.[3]).toBe(CHECKOUT_ELECTRON)
})

test('with no Electron the model is told it can’t draw and gets the Mermaid source in a fence', async ($, on) => {
  const { ran } = fakeRenders(on, { electron: [] })

  const call = await show($, 'Loop')
  expect(call.deny).toContain("Can't draw: Dominus's Electron isn't installed")
  expect(call.deny).toContain('```mermaid\nflowchart TD\n A-->B\n```')
  expect(call.deny).not.toContain('failed to render')
  expect(ran.some(argv => isDraw(argv))).toBe(false)
})

test('with no Electron an SVG comes back in an svg fence', async ($, on) => {
  fakeRenders(on, { electron: [] })

  const call = await showSvg($, 'Hand drawn')
  expect(call.deny).toContain("Can't draw")
  expect(call.deny).toContain(`\`\`\`svg\n${SVG}\n\`\`\``)
})

test('a source holding a fence gets a longer one', async ($, on) => {
  fakeRenders(on, { electron: [] })

  const call = await $.tool.call({ tool: 'mcp__diagram-pane__show', title: 'Note', mermaid: 'flowchart TD\n A["```"]-->B' })
  expect(call.deny).toContain('````mermaid\n')
})

test('the pane file carries each diagram’s source for the desktop app', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  await showSvg($, 'Hand drawn')
  const [mermaid, svg] = JSON.parse(written[PANE_FILE]!).diagrams
  expect(mermaid).toMatchObject({ title: 'Loop', kind: 'mermaid', source: 'flowchart TD\n A-->B' })
  expect(svg).toMatchObject({ title: 'Hand drawn', kind: 'svg', source: SVG })
})
