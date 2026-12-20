export function measure() {
  const out = []
  const W = innerWidth
  const H = innerHeight
  const labelOf = el => {
    const label = el.getAttribute('aria-label') || el.getAttribute('data-testid') || (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} "${label}"`
  }
  const shown = el => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const cs = getComputedStyle(el)
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0
  }
  const scrolls = cs => /(auto|scroll)/.test(cs.overflowX + cs.overflowY)
  const ellipsis = el => {
    for (let e = el; e && e !== document.body; e = e.parentElement) if (getComputedStyle(e).textOverflow === 'ellipsis') return true
    return false
  }
  const inTerminal = el => !!el.closest('.xterm')
  const things = [...document.querySelectorAll('button, a, input, textarea, select, [role=tab], [role=option], h1, h2, h3, label, .tag, .pill, .chip-edit, .toggle-pill, [role=tooltip], [role=dialog]')].filter(el => shown(el) && !inTerminal(el))

  if (document.documentElement.scrollWidth > W + 1) out.push(`the page is ${document.documentElement.scrollWidth}px wide in a ${W}px window`)

  for (const el of things) {
    const r = el.getBoundingClientRect()
    const floats = el.matches('[role=tooltip], [role=dialog]')
    let clipped = null
    let reachable = false
    const fixed = getComputedStyle(el).position === 'fixed'
    for (let a = fixed ? null : el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (scrolls(cs) && !floats) {
        reachable = true
        break
      }
      if (/(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY)) {
        const ar = a.getBoundingClientRect()
        if (r.right > ar.right + 1 || r.left < ar.left - 1 || r.bottom > ar.bottom + 1 || r.top < ar.top - 1) {
          clipped = a
          break
        }
      }
    }
    if (clipped && !ellipsis(el)) out.push(`${labelOf(el)} is cut off by ${labelOf(clipped)}`)
    const float = el.parentElement?.closest('[role=tooltip], [role=dialog]')
    if (float) {
      const fr = float.getBoundingClientRect()
      if (r.right > fr.right + 1 || r.left < fr.left - 1) out.push(`${labelOf(el)} hangs off ${labelOf(float)}`)
    }
    if (!reachable && !clipped && (r.right > W + 1 || r.bottom > H + 1 || r.left < -1 || r.top < -1)) out.push(`${labelOf(el)} is outside the window (${Math.round(r.left)},${Math.round(r.top)} to ${Math.round(r.right)},${Math.round(r.bottom)})`)
    if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'tab') && !ellipsis(el) && !el.closest('.card') && !el.querySelector(':scope > .shut-count') && el.scrollWidth > el.clientWidth + 2) out.push(`${labelOf(el)}: its text is ${el.scrollWidth}px in ${el.clientWidth}px`)
  }

  for (const el of document.querySelectorAll('body *')) {
    if (inTerminal(el) || !shown(el)) continue
    const text = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim()
    if (text.split(/\s+/).length < 4) continue
    const r = el.getBoundingClientRect()
    const lh = Number.parseFloat(getComputedStyle(el).lineHeight) || 18
    if (r.width < 110 && r.height > lh * 3.5) out.push(`${labelOf(el)} is squeezed to ${Math.round(r.width)}px wide, ${Math.round(r.height / lh)} lines`)
  }

  const controls = things.filter(el => el.matches('button, input, textarea, select, [role=tab], [role=option]') && !el.classList.contains('scrim'))
  const topLayer = el => el.closest('[role=dialog], .over, .drawer, [role=tooltip]')
  const seen = el => {
    const r = el.getBoundingClientRect()
    const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
    for (let a = el.parentElement; a; a = a.parentElement) {
      const cs = getComputedStyle(a)
      if (!/(hidden|clip|auto|scroll)/.test(cs.overflowX + cs.overflowY)) continue
      const c = a.getBoundingClientRect()
      box.left = Math.max(box.left, c.left)
      box.top = Math.max(box.top, c.top)
      box.right = Math.min(box.right, c.right)
      box.bottom = Math.min(box.bottom, c.bottom)
    }
    return box
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      const a = controls[i]
      const b = controls[j]
      if (a.contains(b) || b.contains(a) || topLayer(a) !== topLayer(b)) continue
      if (a.closest('.x-row') && a.closest('.x-row') === b.closest('.x-row')) continue
      const p = seen(a)
      const q = seen(b)
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left)
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
      if (x > 2 && y > 2) out.push(`${labelOf(a)} overlaps ${labelOf(b)} by ${Math.round(x)}×${Math.round(y)}px`)
    }
  }

  const before = document.activeElement
  const outlined = [...controls.filter(el => !el.disabled && el.tabIndex >= 0), ...document.querySelectorAll('.sel')].filter(shown)
  for (const el of new Set(outlined)) {
    if (el.matches('button, input, textarea, select, [role=tab], [role=option]')) el.focus({ preventScroll: true, focusVisible: true })
    const cs = getComputedStyle(el)
    const reach = cs.outlineStyle === 'none' ? 0 : Number.parseFloat(cs.outlineWidth) + Number.parseFloat(cs.outlineOffset)
    if (reach <= 0) continue
    const r = el.getBoundingClientRect()
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a)
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
      const ar = a.getBoundingClientRect()
      const box = { l: ar.left + a.clientLeft, t: ar.top + a.clientTop, r: ar.left + a.clientLeft + a.clientWidth, b: ar.top + a.clientTop + a.clientHeight }
      const scrollsY = /auto|scroll/.test(s.overflowY)
      const moreAbove = scrollsY && a.scrollTop > 0.5
      const moreBelow = scrollsY && a.scrollTop + a.clientHeight < a.scrollHeight - 0.5
      const cut = [
        r.left >= box.l - 0.5 && r.left - reach < box.l - 0.5 && 'left',
        r.right <= box.r + 0.5 && r.right + reach > box.r + 0.5 && 'right',
        !moreAbove && r.top >= box.t - 0.5 && r.top - reach < box.t - 0.5 && 'top',
        !moreBelow && r.bottom <= box.b + 0.5 && r.bottom + reach > box.b + 0.5 && 'bottom',
      ].filter(Boolean)
      if (cut.length) out.push(`${labelOf(el)}: its ${el.classList.contains('sel') ? 'selection outline' : 'focus ring'} is cut off on the ${cut.join(' and ')} by ${labelOf(a)}`)
      break
    }
  }
  if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  else document.activeElement?.blur()
  for (const term of document.querySelectorAll('.term')) {
    const r = term.getBoundingClientRect()
    if (shown(term) && r.width > 0 && r.width < 440) out.push(`${labelOf(term)} is only ${Math.round(r.width)}px wide`)
  }
  return out
}

export const SIZES = [
  [960, 600],
  [960, 1080],
  [1100, 700],
  [1280, 800],
  [1440, 900],
  [1920, 1080],
  [2560, 1440],
]
