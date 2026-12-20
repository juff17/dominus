type Text = { title: string; body: string }
export type Saved = Text & { version: number }
export type DraftEdit = Text & { base: Saved }

const stored = ({ title, body }: Text): string => JSON.stringify([title.replace(/\s+/g, ' ').trim(), body.replace(/\r\n/g, '\n').trim()])

export const editOf = ({ title, body, version }: Saved): DraftEdit => ({ title, body, base: { title, body, version } })
export const isEdited = (e: DraftEdit): boolean => e.title !== e.base.title || e.body !== e.base.body

export function followed(e: DraftEdit, now: Saved): DraftEdit {
  if (e.base.version === now.version) return e
  return !isEdited(e) || stored(e) === stored(now) ? editOf(now) : e
}
