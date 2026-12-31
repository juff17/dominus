import { useEffect, useRef, useState } from 'preact/hooks'
import { First, useApi } from './api.ts'
import { useSync } from './effects.ts'
import { PAGE, canPage } from './fold.ts'

const SEARCH_MS = 50
const MOST_WAITED_MS = 1000
const LATE_MS = 800
const AHEAD_PX = 400

type Search<T> = ReturnType<typeof useApi<T>> & { asked: string }
export function useSearch<T>(typed: string, urlOf: (asked: string) => string | null): Search<T> {
  const [asked, setAsked] = useState(typed)
  const url = urlOf(asked)
  const read = useApi<T>(url, [], asked ? First.Reply : First.Last)
  const isBusy = url !== null && read.isLoading
  useSync(() => {
    if (typed === asked) return null
    const timer = setTimeout(() => setAsked(typed), isBusy ? MOST_WAITED_MS : SEARCH_MS)
    return () => clearTimeout(timer)
  }, [typed, asked, isBusy])
  return { ...read, asked }
}

export function useLate(isOn: boolean): boolean {
  const [isLate, setLate] = useState(false)
  useSync(() => {
    if (!isOn) return null
    const timer = setTimeout(() => setLate(true), LATE_MS)
    return () => {
      clearTimeout(timer)
      setLate(false)
    }
  }, [isOn])
  return isOn && isLate
}

type Older = { loaded: number; isLoading: boolean; hasFailed: boolean; load: () => void }
type Paged<T> = { page: T | null; q: string; error: string | null; isLoading: boolean; older: Older | null }

type Page = { limit: number; q?: string }
export function usePaged<T extends { total: number }>(urlOf: (page: Page) => string, typed: string, rowsOf: (page: T) => readonly unknown[]): Paged<T> {
  const [grown, setGrown] = useState({ q: typed, limit: PAGE })
  const limitOf = (q: string) => (grown.q === q ? grown.limit : PAGE)
  const { asked: q, data, error, isLoading, reload } = useSearch<T>(typed, asked => urlOf({ limit: limitOf(asked), q: asked || undefined }))
  const limit = limitOf(q)
  const last = useRef<{ page: T; q: string } | null>(null)
  if (data) last.current = { page: data, q }
  const held = last.current
  const loaded = held ? rowsOf(held.page).length : 0
  const hasFailed = error !== null
  const isPaging = held?.q === q && canPage({ loaded, total: held.page.total, limit, isWaiting: isLoading || hasFailed })
  const load = () => {
    if (isLoading) return
    if (hasFailed) reload()
    else setGrown({ q, limit: limit + PAGE })
  }
  return { page: held?.page ?? null, q: held?.q ?? '', error, isLoading, older: isPaging ? { loaded, isLoading, hasFailed, load } : null }
}

export function ShowOlder({ older: { loaded, isLoading, hasFailed, load } }: { older: Older }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || isLoading || hasFailed) return
    const near = new IntersectionObserver(seen => seen.some(e => e.isIntersecting) && load(), { root: el.closest('.side, .queue, .chat-flow, .transcript-body'), rootMargin: `${AHEAD_PX}px 0px` })
    near.observe(el)
    return () => near.disconnect()
  }, [loaded, isLoading, hasFailed])
  return (
    <button ref={ref} type="button" class="link more-btn" aria-busy={isLoading} onClick={load}>
      {isLoading ? 'Reading older…' : hasFailed ? 'Couldn’t read older. Try again' : 'Show older'}
    </button>
  )
}
