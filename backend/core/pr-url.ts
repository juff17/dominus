import { ForgeId } from './forge.ts'
import { LONGEST_LINK, isNumbered } from './pr-label.ts'

export type PrRef = { forge: ForgeId; host: string; repo: string; number: number }

export function parsePrUrl(url: string): PrRef | null {
  if (url.length > LONGEST_LINK) return null
  const gh = /^https?:\/\/([^/]+)\/([^?#]+?)\/pull\/(\d+)/i.exec(url)
  if (gh) return !isNumbered(gh[2], gh[3]) ? null : { forge: ForgeId.Gh, host: gh[1].toLowerCase(), repo: gh[2], number: Number(gh[3]) }
  const gl = /^https?:\/\/([^/]+)\/([^?#]+?)(?:\/-)?\/merge_requests\/(\d+)/i.exec(url)
  return gl && isNumbered(gl[2], gl[3]) ? { forge: ForgeId.Gl, host: gl[1].toLowerCase(), repo: gl[2], number: Number(gl[3]) } : null
}
