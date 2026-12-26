(opts) => {
  const VOID = new Set(['area','base','br','col','embed','hr','img','input','link','meta','source','track','wbr'])
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;').replace(/\{\{/g, '{&#8203;{')
  const escA = s => esc(s).replace(/"/g, '&quot;')
  const px = n => `${Math.round(n * 100) / 100}px`
  const units = css => css.replace(/(?<![\w#.-])(-?\d*\.?\d+)v([hw])\b/g, (_, n, a) => `calc(${n} * var(--ds-v${a}))`)
  const images = []
  const DROP = new Set(['data-testid', 'tabindex', 'autofocus', 'spellcheck', 'autocomplete', 'contenteditable', 'nonce', 'draggable'])
  const open = document.querySelector('select:open')
  const pickers = []
  const styled = (cs, keys) => escA(keys.map(k => `${k}: ${cs.getPropertyValue(k)}`).join('; '))
  if (open) {
    const ps = getComputedStyle(open, '::picker(select)')
    const items = [...open.querySelectorAll('option, optgroup > legend, hr')].filter(o => o.getClientRects().length)
    const rects = items.map(o => o.getBoundingClientRect())
    const l = Math.min(...rects.map(r => r.left)), t = Math.min(...rects.map(r => r.top)), r = Math.max(...rects.map(x => x.right)), b = Math.max(...rects.map(x => x.bottom))
    const n = k => parseFloat(ps.getPropertyValue(k)) || 0
    const left = l - n('padding-left') - n('border-left-width'), top = t - n('padding-top') - n('border-top-width')
    const w = r - l + n('padding-left') + n('padding-right') + n('border-left-width') + n('border-right-width')
    let h = b - t + n('padding-top') + n('padding-bottom') + n('border-top-width') + n('border-bottom-width')
    const max = parseFloat(ps.maxHeight); if (max) h = Math.min(h, max)
    const rows = items.map((o, i) => {
      const cs = getComputedStyle(o), q = rects[i]
      const check = o.selected ? `<svg width="14" height="18" viewBox="0 0 14 18" aria-hidden="true" style="margin-left: auto; flex-shrink: 0; order: 1; fill: none; stroke: ${getComputedStyle(document.documentElement).getPropertyValue('--patina')}; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round"><path d="M2 9.5l3.2 3.2L12 6"></path></svg>` : ''
      return `<div role="option" aria-selected="${o.selected}" style="position: absolute; left: ${px(q.left - left - n('border-left-width'))}; top: ${px(q.top - top - n('border-top-width'))}; width: ${px(q.width)}; height: ${px(q.height)}; box-sizing: border-box; margin: 0; display: flex; align-items: center; ${styled(cs, ['padding','border-radius','background-color','color','font-family','font-size','font-weight','line-height','gap','white-space'])}"><span>${esc(o.label || o.textContent)}</span>${check}</div>`
    })
    pickers.push(`<div role="listbox" class="ds-picker" style="position: fixed; z-index: 1000; left: ${px(left)}; top: ${px(top)}; width: ${px(w)}; height: ${px(h)}; box-sizing: border-box; margin: 0; overflow: hidden; ${styled(ps, ['border','border-radius','background-color','box-shadow'])}">${rows.join('')}</div>`)
  }
  const marks = el => ['hover', 'focus', 'focus-visible', 'focus-within', 'active'].filter(p => el.matches(`:${p}`)).filter(p => !(p === 'hover' && !opts.hover)).map(p => `is-${p}`)
  const svgNs = 'http://www.w3.org/2000/svg'
  function styleOf(el, extra) {
    let s = el.getAttribute('style') ?? ''
    if (s) s = units(s)
    const cs = el.namespaceURI === svgNs ? null : getComputedStyle(el)
    if (cs && cs.position === 'fixed' && cs.positionAnchor && cs.positionAnchor !== 'auto' && cs.positionAnchor !== 'normal' && cs.positionAnchor !== 'none') {
      const r = el.getBoundingClientRect()
      extra = { ...extra, position: 'fixed', inset: 'auto', left: px(r.left), top: px(r.top), width: px(r.width), 'position-anchor': 'none', 'position-try-fallbacks': 'none' }
    }
    if (extra) s = [s.replace(/;\s*$/, ''), ...Object.entries(extra).map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('; ')
    return s
  }
  function attrs(el, extra) {
    const out = []
    const cls = [...(el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean), ...marks(el), ...(el === open ? ['is-open'] : []), ...(el.indeterminate ? ['is-mixed'] : [])]
    if (cls.length) out.push(`class="${escA(cls.join(' '))}"`)
    const s = styleOf(el, extra)
    if (s) out.push(`style="${escA(s)}"`)
    const tag = el.localName
    for (const a of el.attributes) {
      const n = a.name
      if (n === 'class' || n === 'style' || DROP.has(n) || n.startsWith('on')) continue
      if ((tag === 'input' || tag === 'textarea' || tag === 'select') && (n === 'value' || n === 'checked')) continue
      if (tag === 'option' && n === 'selected') continue
      if (tag === 'img' && n === 'src') continue
      if (tag === 'a' && n === 'href') { out.push('href="#"'); continue }
      if (a.value === '' && ['disabled', 'hidden', 'readonly', 'multiple', 'open', 'inert'].includes(n)) { out.push(`${n}="{{ true }}"`); continue }
      out.push(`${n}="${escA(a.value)}"`)
    }
    if (tag === 'input') {
      if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked) out.push('checked="{{ true }}"') ; if (el.hasAttribute('value')) out.push(`value="${escA(el.value)}"`) }
      else if (el.value) out.push(`value="${escA(el.value)}"`)
    }
    if (tag === 'select') out.push(`value="${escA(el.value)}"`)
    if (tag === 'textarea') out.push(`value="${escA(el.value)}"`)
    if (tag === 'img') { images.push(el.src); out.push(`src="__IMG${images.length - 1}__"`) }
    return out.length ? ` ${out.join(' ')}` : ''
  }
  const isGone = el => el.localName === 'script' || el.classList?.contains('xterm-helpers') || el.classList?.contains('xterm-char-measure-element') || el.classList?.contains('xterm-width-cache-measure-container')
  function node(n, extraOf) {
    if (n.nodeType === 3) return /^\s*\n\s*$/.test(n.data) && n.parentElement && /pre|break/.test(getComputedStyle(n.parentElement).whiteSpace) ? `&#8203;${n.data}` : esc(n.data)
    if (n.nodeType !== 1 || isGone(n)) return ''
    const tag = n.localName
    let extra = extraOf?.(n)
    if (extra === null) return ''
    if (tag === 'canvas') { images.push(n.toDataURL()); const r = n.getBoundingClientRect(); return `<img alt="" style="width: ${px(r.width)}; height: ${px(r.height)}" src="__IMG${images.length - 1}__">` }
    if (tag === 'style') return `<style>${n.textContent || [...(n.sheet?.cssRules ?? [])].map(r => r.cssText).join('\n')}</style>`
    const parent = n.parentElement
    if (parent && (parent.scrollTop || parent.scrollLeft) && n === parent.firstElementChild) {
      const cs = getComputedStyle(n)
      extra = { ...extra, ...(parent.scrollTop ? { 'margin-top': px((parseFloat(cs.marginTop) || 0) - parent.scrollTop) } : {}), ...(parent.scrollLeft ? { 'margin-left': px((parseFloat(cs.marginLeft) || 0) - parent.scrollLeft) } : {}) }
    }
    const a = attrs(n, extra)
    if (VOID.has(tag)) return `<${tag}${a}>`
    if (tag === 'textarea') return `<textarea${a}></textarea>`
    return `<${tag}${a}>${[...n.childNodes].map(c => node(c, extraOf)).join('')}</${tag}>`
  }
  const tops = () => [...document.body.children].filter(e => !isGone(e) && e.localName !== 'style')
  let html, w, h, rect
  if (opts.clip) {
    const all = [...document.querySelectorAll(opts.clip)].filter(e => e.getClientRects().length)
    const el = all[opts.nth ?? 0]
    if (!el) throw new Error(`clip matched nothing: ${opts.clip}`)
    const r = el.getBoundingClientRect(), pad = opts.pad ?? 0
    w = Math.ceil(r.width + pad * 2); h = Math.ceil(r.height + pad * 2)
    rect = { x: r.left, y: r.top, width: r.width, height: r.height }
    const up = new Set(); for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) up.add(p)
    let bg = 'rgba(0, 0, 0, 0)'; for (let p = el.parentElement; p && bg === 'rgba(0, 0, 0, 0)'; p = p.parentElement) bg = getComputedStyle(p).backgroundColor
    const text = getComputedStyle(el.parentElement)
    const inherit = ['color', 'font', 'letter-spacing', 'text-align', 'white-space'].map(k => `${k}: ${text.getPropertyValue(k)}`).join('; ')
    const extraOf = n => {
      if (n === el) {
        const cs = getComputedStyle(el)
        return { position: 'absolute', inset: 'auto', left: px(pad), top: px(pad), width: px(r.width), height: px(r.height), margin: '0', transform: 'none', 'max-width': 'none', 'max-height': 'none', 'box-sizing': 'border-box', ...(cs.zIndex !== 'auto' ? { 'z-index': '1' } : {}) }
      }
      if (up.has(n)) {
        const cs = getComputedStyle(n)
        if (cs.containerType !== 'normal') { const q = n.getBoundingClientRect(); return { position: 'static', display: 'block', width: px(q.width), height: px(q.height), padding: '0', margin: '0', border: '0', background: 'none', transform: 'none', 'max-width': 'none', overflow: 'visible' } }
        return { display: 'contents' }
      }
      if (n.parentElement && up.has(n.parentElement)) return null
      return undefined
    }
    const top = tops().find(t => t === el || t.contains(el))
    const shell = n => {
      if (n === el || !up.has(n)) return node(n, extraOf)
      const kid = [...n.children].find(c => c === el || c.contains(el))
      return `<${n.localName}${attrs(n, extraOf(n))}>${shell(kid)}</${n.localName}>`
    }
    html = `<div style="display: contents; ${escA(inherit)}">${shell(top)}</div>`
    const also = (opts.also ?? []).flatMap(s => [...document.querySelectorAll(s)])
    html += also.map(a => node(a)).join('')
    return { html, w, h, rect, pad, bg: opts.bg ?? bg, images, code: document.documentElement.dataset.code, vw: innerWidth, vh: innerHeight }
  }
  html = tops().map(t => node(t)).join('') + pickers.join('')
  w = innerWidth; h = innerHeight
  let off = null
  if (opts.crop) {
    const q = Array.isArray(opts.crop) ? { left: opts.crop[0], top: opts.crop[1], width: opts.crop[2], height: opts.crop[3] } : (() => { const e = [...document.querySelectorAll(opts.crop)].filter(x => x.getClientRects().length)[opts.nth ?? 0]; if (!e) throw new Error(`crop matched nothing: ${opts.crop}`); const r = e.getBoundingClientRect(), p = opts.pad ?? 0; const left = Math.max(0, Math.floor(r.left - p)), top = Math.max(0, Math.floor(r.top - p)); return { left, top, width: Math.min(innerWidth, Math.ceil(r.right + p)) - left, height: Math.min(innerHeight, Math.ceil(r.bottom + p)) - top } })()
    off = q; w = q.width; h = q.height
    html = `<div style="position: absolute; left: ${-q.left}px; top: ${-q.top}px; width: ${innerWidth}px; height: ${innerHeight}px; display: flex; flex-direction: column; contain: layout">${html}</div>`
  }
  return { html, w, h, rect: off ? { x: off.left, y: off.top, width: w, height: h } : { x: 0, y: 0, width: w, height: h }, pad: 0, bg: null, images, code: document.documentElement.dataset.code, vw: innerWidth, vh: innerHeight }
}
