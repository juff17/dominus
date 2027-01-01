import { isRecord } from '../../core/json.ts'
import { logger } from '../../core/log.ts'
import { readStateFile } from '../../core/state-file.ts'
import { type Links, linksOf } from './board.ts'
import { type Board, type Person, isBoard } from '../../clients/jira/tracker.ts'

const log = logger('tickets')

export type Cache = { boardId: string; board: Board | null; fetchedAt: number; me: Person | null; mcp: { ok: boolean; at: number } | null; cloudFor?: string; meFor?: string; boardSite?: string }

function cacheOf(v: unknown): Cache | null {
  if (!isRecord(v) || typeof v.boardId !== 'string') return null
  const board = isBoard(v.board) ? v.board : null
  const me = isRecord(v.me) && typeof v.me.id === 'string' ? (v.me as Person) : null
  const mcp = isRecord(v.mcp) && typeof v.mcp.ok === 'boolean' && typeof v.mcp.at === 'number' ? { ok: v.mcp.ok, at: v.mcp.at } : null
  const text = (x: unknown) => (typeof x === 'string' ? x : '')
  return { boardId: v.boardId, board, fetchedAt: typeof v.fetchedAt === 'number' ? v.fetchedAt : 0, me, mcp, cloudFor: text(v.cloudFor), meFor: text(v.meFor), boardSite: text(v.boardSite) }
}

export const readCache = (file: string): Cache | null => readStateFile({ file, parse: cacheOf, log })
export const readLinks = (file: string): Record<string, Links> => readStateFile({ file, parse: linksOf, log })
