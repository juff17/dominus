export const BOARD_GAP_MS = 15_000

export const isBoardDue = (now: number, fetchedAt: number, askedAt: number): boolean => Math.abs(now - Math.max(fetchedAt, askedAt)) >= BOARD_GAP_MS
