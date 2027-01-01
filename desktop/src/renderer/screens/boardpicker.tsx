import { useEffect, useRef, useState } from 'preact/hooks'
import { messageOf } from '../api.ts'
import { type Got, actOn, send } from '../endpoints.ts'
import { Banner, Dialog, Row } from '../parts.tsx'
import { Tone } from '../states.ts'
import { Empty, Search, autoFocus } from '../ui.tsx'

type BoardChoice = Got<'GET /v1/tickets/boards'>['boards'][number]
type BoardList = { boards: BoardChoice[] } | { why: string }

const BOARDS_FOR_MS = 5 * 60 * 1000
let boardList: { at: number; got: Promise<BoardList> } | null = null

const askBoards = (q: string): Promise<BoardList> =>
  send('GET /v1/tickets/boards', { q }).then(r => (r.status === 200 ? { boards: r.body.boards } : { why: messageOf(r).message }))

export function loadBoards(): Promise<BoardList> {
  if (boardList && Math.abs(Date.now() - boardList.at) < BOARDS_FOR_MS) return boardList.got
  const got = askBoards('')
  const mine = { at: Date.now(), got }
  boardList = mine
  void got.then(v => {
    if ('why' in v && boardList === mine) boardList = null
  })
  return got
}

export function forgetBoards(): void {
  boardList = null
}

const matches = (b: BoardChoice, words: string): boolean => `${b.name} ${b.project}`.toLowerCase().includes(words)

const focusFilter = (el: HTMLElement | null): void => autoFocus(el?.querySelector('input') ?? null)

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
    setWhy('')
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
    const res = await actOn('PUT /v1/tickets/board', {}, { boardId: b.id, name: b.name, project: b.project })
    if (res.isOk) {
      close()
      void actOn('POST /v1/tickets/refresh')
    }
  }
  const isReading = (!all && !why) || (words && near && !near.length && !found && !why)
  return (
    <Dialog label="Choose a board" close={close} width="small" isHigh>
      <div class="ticket-picker">
        <form
          ref={focusFilter}
          onSubmit={e => {
            e.preventDefault()
            if (shown?.length === 1) void pick(shown[0])
          }}
        >
          <Search label="Filter boards" value={q} onInput={setQ} />
        </form>
        {why && <Banner tone={Tone.Danger}>Couldn’t read the boards: {why}</Banner>}
        <div class="stack" role="listbox" aria-label="Boards">
          {isReading && <Empty isSmall>Reading the boards…</Empty>}
          {shown?.map(b => (
            <Row key={b.id} isLine role="option" onClick={() => void pick(b)}>
              <span class="ellipsis grow">{b.name}</span>
              <span class="sub mono">{b.project}</span>
            </Row>
          ))}
          {words && near && !near.length && found && !found.length && <Empty isSmall>No board matches “{q.trim()}”.</Empty>}
        </div>
      </div>
    </Dialog>
  )
}
