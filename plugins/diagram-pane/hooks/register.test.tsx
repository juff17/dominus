import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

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
const isDraw = (argv: string[], kind?: 'mermaid' | 'svg' | 'layout') => argv[0] === 'env' && argv[5]?.endsWith('/render/draw.mjs') === true && (!kind || argv[6] === kind)

const fakeRenders = (
  on: On,
  {
    store = {},
    exitCode = (_: string[]) => 0,
    tmux = false,
    job = false,
    hosted = false,
    files = {},
    listed = [],
    closes = {},
    jobs = [],
    png = [720, 860],
    svgOut = '{"width":1600,"height":900,"problems":[]}',
    electron = [RELEASE_ELECTRON],
    links = [],
    present = [],
    refused = [],
    isLive = false,
  }: {
    store?: Record<string, unknown>
    exitCode?: (argv: string[]) => number
    tmux?: boolean
    job?: boolean
    hosted?: boolean
    files?: Record<string, string>
    listed?: string[]
    closes?: Record<string, string[]>
    jobs?: string[]
    png?: [number, number]
    svgOut?: string
    electron?: string[]
    links?: string[]
    present?: string[]
    refused?: string[]
    isLive?: boolean
  } = {},
) => {
  const ran: string[][] = []
  const reads: string[] = []
  const written: Record<string, string> = {}
  let opens = 0
  let session = 'sess-1'
  mock.store(on, store)
  mock.env(on, {
    HOME: '/home/test',
    ...(tmux ? { TMUX: '/tmp/tmux-1000/ghostty,123,0', TMUX_PANE: '%5' } : {}),
    ...(job ? { CLAUDE_JOB_DIR: '/home/test/.claude/jobs/ab12cd34' } : {}),
    ...(hosted ? { DOMINUS_JOB_DIR: '/home/test/.local/state/agent-hub/jobs/ab12cd34' } : {}),
  })
  on('fs.list', (_, e) => {
    if (e.path.endsWith('.closed') && !(e.path in closes)) return { deny: 'ENOENT: no such file' }
    const names = e.path.endsWith('.closed') ? closes[e.path]! : listed
    return { value: names.map(name => ({ name, kind: 'file', size: 1, mtimeMs: 0, isLink: false })) }
  })
  on('fs.exists', (_, e) => (refused.includes(e.path) ? { deny: 'refused' } : { value: present.includes(e.path) || jobs.some(j => e.path === `/home/test/.claude/jobs/${j}`) }))
  on('session.id', () => ({ value: session }))
  on('process.run', (_, e) => {
    ran.push([...e.argv])
    if (e.argv[0] === 'mv' && e.argv[2]! in written) written[e.argv[3]!] = written[e.argv[2]!]!
    const out =
      e.argv[0] === 'mktemp' || (e.argv[0] === 'sh' && e.argv[2]?.includes('mktemp'))
        ? `${SCRATCH}\n`
        : e.argv[0] === 'stat'
          ? '64769:1234\n'
          : isDraw(e.argv, 'svg') || isDraw(e.argv, 'layout')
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
    if (isLive && e.path in written) return { value: written[e.path]! }
    return { value: { base64: pngHeader(...png) } }
  })
  on('fs.stat', (_, e) => {
    if (e.path.includes('/dominus/current/')) {
      if (!electron.includes(e.path)) return { deny: 'ENOENT: no such file' }
      return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: false } }
    }
    return { value: { kind: 'file', size: 1, mtimeMs: 0, isLink: links.includes(e.path) } }
  })
  on('ui.open', () => {
    opens++
    return { value: { isPlaced: true } }
  })
  on('ui.log', () => ({ value: undefined }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', () => ({ sessionId: session }))
  return {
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

test('a rendered diagram is kept as a PNG and shown in the Dominus app', async ($, on) => {
  const { ran, opens } = fakeRenders(on)

  const call = await show($, 'Loop')
  expect(call.deny).toBeUndefined()
  expect(call.result).toContain("the Dominus app's Diagrams")
  expect(opens()).toBe(0)
  const draw = drawOf(ran, 'mermaid')
  const drawn = draw?.[8]
  expect(drawn).toBe(`${SCRATCH}/diagram.png`)
  expect(keptAs(ran, drawn!)).toMatch(/^\/home\/test\/\.cache\/claude-diagram-pane\/.+\.png$/)
  expect(ran).toContainEqual(['rm', '-rf', SCRATCH])
  expect(ran.find(argv => argv[0] === 'sh' && argv[2]?.includes('mktemp'))?.[4]).toBe('/home/test/.local/share/claude-diagram-pane/tmp')
})

test('a parse error goes back to the model', async ($, on) => {
  fakeRenders(on, { exitCode: argv => (isDraw(argv, 'mermaid') ? 1 : 0) })

  const call = await show($, 'Bad')
  expect(call.deny).toContain('Parse error on line 2')
  expect(call.deny).not.toContain('at foo')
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

const PANE_FILE = '/home/test/.cache/claude-diagram-pane/panes/ghostty-5.json'

const sessions = (tabs: Record<string, ReturnType<typeof saved>[]>, current = 0) => ({
  sessions: Object.fromEntries(Object.entries(tabs).map(([id, diagrams]) => [id, { diagrams, current, used: 1 }])),
})

test('a resumed session gets its own tabs back with the same one open', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true, store: sessions({ 'sess-1': [saved('a', 1), saved('b', 2)], other: [saved('c', 3)] }) })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const state = JSON.parse(written[PANE_FILE]!)
  expect(state.diagrams.map((d: { title: string }) => d.title)).toEqual(['Saved a', 'Saved b'])
  expect(state.current).toBe(0)
})

test('tabs saved the old way, all sessions under one key, still come back to each session', async ($, on) => {
  const { setSession, written } = fakeRenders(on, { tmux: true, store: sessions({ other: [saved('c', 3)] }) })
  const shownTitle = () => JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title).join()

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
  const { ran, written } = fakeRenders(on, { tmux: true, store: sessions({ 'sess-1': full }) })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'New')
  expect(ran).toContainEqual(['rm', '-f', '/home/test/.cache/claude-diagram-pane/d7.png'])
  const titles = JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)
  expect(titles).toHaveLength(50)
  expect(titles.at(-1)).toBe('New')
  expect(titles).not.toContain('Saved d7')
})

test('a new session starts with no tabs, whatever other sessions saved', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true, store: { ...sessions({ other: [saved('c', 3)] }), diagrams: [saved('old', 1)], current: 0 } })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.parse(written[PANE_FILE]!).diagrams).toEqual([])
})

test('in tmux the tabs go to a file for the pane, named for its session', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(JSON.parse(written[PANE_FILE]!)).toEqual({ session: 'sess-1', diagrams: [], current: 0, closes: 1 })
  await show($, 'Loop')
  const state = JSON.parse(written[PANE_FILE]!)
  expect(state.session).toBe('sess-1')
  expect(state.diagrams.map((d: { title: string }) => d.title)).toEqual(['Loop'])
})

test('diagrams drawn at the same time all show', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true, isLive: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const calls = await Promise.all([show($, 'One'), show($, 'Two'), showSvg($, 'Three')])
  expect(calls.map(call => call.deny)).toEqual([undefined, undefined, undefined])
  const titles = JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)
  expect(titles.sort()).toEqual(['One', 'Three', 'Two'])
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

const CLOSES_WHY = 'A close request outside the diagram-id form, or a link, reached rm. Remove close requests only by name and by the folder’s device and inode, so a link to ~/.ssh can’t get files deleted.'

test('a close request not named for a diagram id never reaches rm', async ($, on) => {
  const closes: Record<string, string[]> = {}
  const { written, ran } = fakeRenders(on, { tmux: true, closes })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'First')
  const first = JSON.parse(written[PANE_FILE]!).diagrams[0].id as string
  const dir = PANE_FILE.replace(/\.json$/, '.closed')
  const planted = ['..%2F..%2F.ssh%2Fid_ed25519', '%2E%2E', 'id_ed25519', '1-a.b', '1-A', `${first}%2Fx`]
  closes[dir] = planted
  await show($, 'Second')
  expect(ran.some(argv => argv[0] === 'sh' && argv[4] === dir), CLOSES_WHY).toBe(false)
  const name = encodeURIComponent(first).replace(/\./g, '%2E')
  closes[dir] = [...planted, name]
  await show($, 'Third')
  const removed = ran.find(argv => argv[0] === 'sh' && argv[4] === dir)
  expect(removed?.slice(5), CLOSES_WHY).toEqual(['64769:1234', name])
})

test('a pane file that is a link is never read, so a planted link can’t feed the pane another file', async ($, on) => {
  const { reads, written } = fakeRenders(on, { tmux: true, links: [PANE_FILE], files: { [PANE_FILE]: JSON.stringify({ session: 'sess-1', diagrams: [], current: 0 }) } })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'First')
  await show($, 'Second')
  expect(reads, CLOSES_WHY).not.toContain(PANE_FILE)
  expect(JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title), CLOSES_WHY).toEqual(['First', 'Second'])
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

const ENDED_FILE = `${CACHE}/panes/ended-sess-1.json`

for (const reason of ['prompt_input_exit', 'clear'])
  test(`a session that ends with ${reason} leaves its diagrams for dominusd to keep`, async ($, on) => {
    const { written } = fakeRenders(on, { tmux: true })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await show($, 'Loop')
    await $.session.end({ reason } as never)
    const state = JSON.parse(written[ENDED_FILE]!)
    expect(state.session).toBe('sess-1')
    expect(state.diagrams.map((d: { title: string }) => d.title)).toEqual(['Loop'])
  })

test('a session that drew nothing leaves nothing to keep', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(written[ENDED_FILE]).toBeUndefined()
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
  const full = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`old-${i}`, [saved(`d${i}`, i + 1)]]))
  const { ran } = fakeRenders(on, { store: sessions(full) })
  const deleted = () => ran.filter(argv => argv[0] === 'rm' && argv[2]?.endsWith('.png'))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.session.end({ reason: 'prompt_input_exit' } as never)
  expect(deleted()).toEqual([])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Flow')
  expect(deleted()).toHaveLength(1)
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
  expect(ran, 'Finished diagram files must be moved in with mv -fT from a scratch folder on the same filesystem. A rename replaces a link planted at the target instead of writing through it, and stays atomic.').toContainEqual(['mv', '-fT', `${SCRATCH}/pane.json`, JOB_FILE])
})

test('a job keeps its file when its session ends', async ($, on) => {
  const { ran } = fakeRenders(on, { job: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  await $.session.end({ reason: 'other' } as never)
  expect(ran.filter(argv => argv[0] === 'rm' && argv.includes(JOB_FILE))).toEqual([])
})

test('a job hands over the files of jobs that are gone, and no tab files', async ($, on) => {
  const listed = ['job-ab12cd34.json', 'job-old.json', 'ghostty-5.json']
  const { ran } = fakeRenders(on, { job: true, listed, jobs: ['ab12cd34'] })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(ran.filter(argv => argv[0] === 'mv' && argv[2]?.includes('/job-'))).toEqual([['mv', '-fT', `${CACHE}/panes/job-old.json`, `${CACHE}/panes/ended-job-old.json`]])
  const removed = ran.filter(argv => argv[0] === 'rm' && argv[2] !== SCRATCH).map(argv => argv[2])
  expect(removed).toEqual([`${CACHE}/panes/job-old.closed`])
})

test('a job on Dominus’s own host writes its tabs to a file named for the job', async ($, on) => {
  const { written } = fakeRenders(on, { tmux: false, hosted: true })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await show($, 'Loop')
  expect(JSON.parse(written[JOB_FILE]!).diagrams.map((d: { title: string }) => d.title)).toEqual(['Loop'])
})

test('hosted jobs and Claude’s own never hand over each other’s files', async ($, on) => {
  const listed = ['job-ab12cd34.json', 'job-host.json', 'job-claude.json', 'job-old.json']
  const present = ['/home/test/.local/state/agent-hub/jobs/ab12cd34', '/home/test/.local/state/agent-hub/jobs/host', '/home/test/.claude/jobs/claude']
  const { ran } = fakeRenders(on, { tmux: false, hosted: true, listed, present })

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(ran.filter(argv => argv[0] === 'mv' && argv[2]?.includes('/job-')).map(argv => argv[2])).toEqual([`${CACHE}/panes/job-old.json`])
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
  const { ran } = fakeRenders(on, { png: [4000, 3000], exitCode: argv => (['magick', 'convert'].includes(argv[0]!) ? 127 : 0) })

  expect((await show($, 'Huge')).deny).toBeUndefined()
  const logged = ran.filter(argv => argv[0] === 'sh' && argv[5] === 'diagram-pane.log').flatMap(argv => argv.slice(7))
  expect(logged.some(line => / WARN diagram-pane: resize failed \{/.test(line))).toBe(true)
})

test('a hand-drawn SVG is drawn by Dominus’s Electron and shows as a tab', async ($, on) => {
  const { ran, written } = fakeRenders(on, { tmux: true })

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
  expect(JSON.parse(written[PANE_FILE]!).diagrams.map((d: { title: string }) => d.title)).toEqual(['Hand drawn'])
})

test('layout problems go back to the model and nothing shows, unless it forces', async ($, on) => {
  const problems = ['"reads state" at 10,20 sits on a line: move it clear of the line', 'a line runs through the box "API" near 50,60: route it around']
  const { ran, written } = fakeRenders(on, { tmux: true, svgOut: JSON.stringify({ width: 1600, height: 900, problems }) })
  const tabs = () => (written[PANE_FILE] ? JSON.parse(written[PANE_FILE]).diagrams.length : 0)

  const call = await showSvg($, 'Crowded')
  expect(call.deny).toContain('found 2 problems')
  expect(call.deny).toContain('- "reads state" at 10,20 sits on a line')
  expect(ran.some(argv => argv[0] === 'rm' && argv.some(a => a.endsWith('.png')) && argv.some(a => a.endsWith('.svg')))).toBe(true)
  expect(tabs()).toBe(0)

  expect((await showSvg($, 'Crowded', true)).deny).toBeUndefined()
  expect(tabs()).toBe(1)
})

test('an SVG that won’t render says why', async ($, on) => {
  fakeRenders(on, { exitCode: argv => (isDraw(argv, 'svg') ? 1 : 0) })

  const call = await showSvg($, 'Broken')
  expect(call.deny).toContain('The SVG failed to render')
  expect(call.deny).not.toContain('at foo')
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

const logLines = (ran: string[][]) => ran.filter(argv => argv[0] === 'sh' && argv[5] === 'diagram-pane.log').flatMap(argv => argv.slice(7))

test('a pane file that is there but unreadable is logged, and the diagram still shows', async ($, on) => {
  const { ran } = fakeRenders(on, { tmux: true, files: { [PANE_FILE]: 'not json' }, present: [PANE_FILE] })

  expect((await show($, 'A')).deny).toBeUndefined()
  expect(logLines(ran).some(line => / WARN diagram-pane: pane file unreadable \{/.test(line) && line.includes(PANE_FILE))).toBe(true)
})

test('a pane file and closes folder that aren’t there yet log nothing', async ($, on) => {
  const { ran } = fakeRenders(on, { tmux: true, files: { [PANE_FILE]: 'not json' } })

  expect((await show($, 'A')).deny).toBeUndefined()
  expect(logLines(ran).some(line => / (WARN|ERROR) /.test(line))).toBe(false)
})

test('a path the engine won’t let the mod check still falls back to the next Electron, and is logged', async ($, on) => {
  const { ran } = fakeRenders(on, { electron: [CHECKOUT_ELECTRON], refused: [RELEASE_ELECTRON] })

  expect((await show($, 'A')).deny).toBeUndefined()
  expect(drawOf(ran, 'mermaid')?.[3]).toBe(CHECKOUT_ELECTRON)
  expect(logLines(ran).some(line => / WARN diagram-pane: electron unreadable \{/.test(line))).toBe(true)
})

const OUTLINE = 'map\na: Agent\nb: You\na -> b: asks'
const PLACED = '<svg viewBox="0 0 10 10"><rect width="4" height="4"/></svg>'
const showLayout = ($: Engine, title: string, outline = OUTLINE) => $.tool.call({ tool: 'mcp__diagram-pane__show_layout', title, outline })

test('an outline is placed by the drawing process, and its SVG is what the app gets', async ($, on) => {
  const { ran, written } = fakeRenders(on, { tmux: true, files: { [`${SCRATCH}/diagram.svg`]: PLACED } })

  expect((await showLayout($, 'Placed')).deny).toBeUndefined()
  const argv = drawOf(ran, 'layout')
  expect(argv?.slice(7)).toEqual([`${SCRATCH}/outline.txt`, `${SCRATCH}/diagram.png`, `${SCRATCH}/diagram.svg`])
  expect(written[`${SCRATCH}/outline.txt`]).toBe(OUTLINE)
  expect(keptAs(ran, `${SCRATCH}/diagram.svg`)).toMatch(/\.svg$/)
  expect(JSON.parse(written[PANE_FILE]!).diagrams[0]).toMatchObject({ title: 'Placed', kind: 'svg', source: PLACED })
})

test('an outline that can’t be read goes back with its line, and nothing is drawn', async ($, on) => {
  const { ran } = fakeRenders(on)

  const call = await showLayout($, 'Broken', 'map\na: Agent\na -> nobody: asks')
  expect(call.deny).toContain('no box has that id')
  expect(ran.some(argv => isDraw(argv))).toBe(false)
})

test('a placed picture shows even when the layout check finds something, and the log says what', async ($, on) => {
  const { ran } = fakeRenders(on, { files: { [`${SCRATCH}/diagram.svg`]: PLACED }, svgOut: JSON.stringify({ width: 10, height: 10, problems: ['"asks" sits on a line'] }) })

  const call = await showLayout($, 'Tight')
  expect(call.deny).toBeUndefined()
  expect(String(call.result)).toContain('found 1 problem left in it: "asks" sits on a line')
  expect(logLines(ran).some(line => / WARN diagram-pane: layout left problems \{/.test(line) && line.includes('sits on a line'))).toBe(true)
})

test('with no Electron an outline comes back in a fence', async ($, on) => {
  fakeRenders(on, { electron: [] })

  const call = await showLayout($, 'Placed')
  expect(call.deny).toContain("Can't draw")
  expect(call.deny).toContain(OUTLINE)
})
