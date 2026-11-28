// Putting a pasted image into a text field: Todo's prompts, the attach
// drawer's brief and Logs' Watch for all do it the same way.

import { type Image, nextNumber, placeholder } from '../../core/images.ts'

// The image is numbered after those the field has, and its placeholder goes
// in at the caret through `insert`, with no space after it, so one Backspace
// takes it out again (tui/line.ts).
export function attachImageTo(into: { images?: Image[] }, path: string, insert: (mark: string) => void): void {
  const n = nextNumber(into.images ?? [])
  into.images = [...(into.images ?? []), { n, path }]
  insert(placeholder(n))
}
