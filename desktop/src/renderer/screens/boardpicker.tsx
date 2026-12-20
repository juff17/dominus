import { useEffect, useRef, useState } from 'preact/hooks'
import { act, call, enc, messageOf } from '../api.ts'
import { autoFocus, Scrim } from '../ui.tsx'

type BoardChoice = { id: string; name: string; project?: string }
type BoardList = { boards: BoardChoice[] } | { why: string }

const BOARDS_FOR_MS = 5 * 60 * 1000
let boardList: { at: number; got: Promise<BoardList> } | null = null

const askBoards = (q: string): Promise<BoardList> =>
  call<{ boards: BoardChoice[] }>('GET', `/v1/tickets/boards?q=${enc(q)}`).then(r => (r.status === 200 ? { boards: r.body.boards } : { why: messageOf(r).message }))

export function loadBoards(): Promise<BoardList> {
  if (boardList && Date.now() - boardList.at < BOARDS_FOR_MS) return boardList.got
  const got = askBoards('')
  const mine = { at: Date.now(), got }
  boardList = mine
  void got.then(v => {
    if ('why' in v && boardList === mine) boardList = null
  })
  return got
}

const matches = (b: BoardChoice, words: string): boolean => `${b.name} ${b.project ?? ''}`.toLowerCase().includes(words)

export function BoardPicker({ close }: { close: () => void }) {
  const [q, setQ] = useState('')
  const [all, setAll] = useState<BoardChoice[] | null>(null)
  const [found, setFound] = useState<BoardChoice[] | null>(null)
  const [why, setWhy] = useState('')
  const asked = useRef(0)
  useEffect(() => {
    void loadBoards().then(v => ('why' in v ? setWhy(v.why) : setAll(v.boards)))
  }, [])
  const words = q.trim().toLowerCase()
  const near = all ? all.filter(b => !words || matches(b, words)) : null
  useEffect(() => {
    setFound(null)
    if (!words || !near || near.length) return
    const mine = ++asked.current
    const timer = setTimeout(() => {
      void askBoards(words).then(v => {
        if (mine !== asked.current) return
        if ('why' in v) setWhy(v.why)
        else setFound(v.boards)
      })
    }, 300)
    return () => clearTimeout(timer)
  }, [words, all])
  const shown = near?.length ? near : found
  const pick = async (b: BoardChoice) => {
    const res = await act('PUT', '/v1/tickets/board', { boardId: b.id, name: b.name, project: b.project })
    if (res.isOk) {
      close()
      void act('POST', '/v1/tickets/refresh')
    }
  }
  return (
    <>
      <Scrim close={close} />
      <div role="dialog" aria-modal="true" aria-label="Pick a board" class="dialog" style={{ top: 120, transform: 'translateX(-50%)', width: 'min(520px, 92vw)' }}>
        <header>
          <h2 class="grow" style={{ fontSize: 'var(--text-lg)' }}>
            Pick a board
          </h2>
          <button type="button" class="icon-btn" aria-label="Close" onClick={close}>
            ×
          </button>
        </header>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: 16 }}>
          <form
            onSubmit={e => {
              e.preventDefault()
              if (shown?.length === 1) void pick(shown[0])
            }}
          >
            <input aria-label="Board name" class="field" ref={autoFocus} placeholder="Type part of the board's name" value={q} onInput={e => setQ((e.target as HTMLInputElement).value)} style={{ width: '100%', outline: 'none' }} />
          </form>
          {why && <div class="banner">{why}</div>}
          <div class="stack" role="listbox" aria-label="Boards" style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 360, overflow: 'auto' }}>
            {!all && !why && <span class="sub">Reading your boards from Jira…</span>}
            {shown?.map(b => (
              <button type="button" key={b.id} role="option" class="link row" onClick={() => void pick(b)} style={{ display: 'flex', gap: 10, padding: '8px 10px', borderRadius: 'var(--radius-md)' }}>
                <span class="grow">{b.name}</span>
                <span class="sub mono" style={{ fontSize: 'var(--text-sm)' }}>
                  {b.project}
                </span>
              </button>
            ))}
            {words && near && !near.length && !found && <span class="sub">Looking in Jira…</span>}
            {words && near && !near.length && found && !found.length && <span class="sub">No board's name has that in it.</span>}
          </div>
        </div>
      </div>
    </>
  )
}
