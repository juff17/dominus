import theme from '../../theme/app.json' with { type: 'json' }

export const P = theme.palette
export const PODS: readonly string[] = theme.pods
export const HUES: readonly string[] = theme.epics
export const ICON_COLORS = theme.icon

export function hueAt(name: string, of: number): number {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0
  return Math.abs(h) % of
}
