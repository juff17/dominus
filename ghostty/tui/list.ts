export const clampScroll = (scroll: number, count: number, height: number): number => Math.max(0, Math.min(scroll, Math.max(0, count - height)))

// Moves as little as it can; the first row wins when first..last doesn't fit.
export function keepInView(scroll: number, first: number, last: number, height: number): number {
  if (last >= scroll + height) scroll = last - height + 1
  if (first < scroll) scroll = first
  return scroll
}

// The first of `count` rows a list `height` rows tall shows so row `sel` is
// in it: from the top until `sel` would fall off the bottom. For a short
// list with no scroll of its own to keep (the sections beside Help), so the
// selected one never goes undrawn.
export const firstShown = (sel: number, count: number, height: number): number => clampScroll(keepInView(0, sel, sel, height), count, height)
