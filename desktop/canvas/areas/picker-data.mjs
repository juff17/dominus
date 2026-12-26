export const openPicker = async (t, select) => {
  await select.click()
  await t.settle(200)
  await t.page.mouse.move(1, 1)
  await t.settle(80)
  await t.page.evaluate(() => {
    const open = document.querySelector('select:open')
    if (!open) throw new Error('the list did not open')
    const round = n => `${Math.round(n * 100) / 100}px`
    const copy = (cs, keys) => Object.fromEntries(keys.map(k => [k, cs.getPropertyValue(k)]))
    const set = (el, o) => { for (const [k, v] of Object.entries(o)) el.style.setProperty(k, v) }
    const TEXT = ['font-family', 'font-size', 'font-weight', 'line-height', 'color', 'white-space', 'text-align']
    const BOX = ['padding', 'border-radius', 'background-color', 'gap', 'align-items', 'flex-direction']
    const ps = getComputedStyle(open, '::picker(select)')
    const n = k => parseFloat(ps.getPropertyValue(k)) || 0
    const options = [...open.querySelectorAll('option')]
    const rects = options.map(o => o.getBoundingClientRect())
    const left = Math.min(...rects.map(r => r.left)) - n('padding-left') - n('border-left-width')
    const top = Math.min(...rects.map(r => r.top)) - n('padding-top') - n('border-top-width')
    const right = Math.max(...rects.map(r => r.right)) + n('padding-right') + n('border-right-width')
    const bottom = Math.max(...rects.map(r => r.bottom)) + n('padding-bottom') + n('border-bottom-width')
    const list = document.createElement('div')
    list.className = 'ds-picker ds-live'
    list.setAttribute('role', 'listbox')
    set(list, { position: 'fixed', 'will-change': 'transform', 'z-index': '1000', left: round(left), top: round(top), width: round(right - left), height: round(bottom - top), 'box-sizing': 'border-box', overflow: 'hidden', ...copy(ps, ['border', 'border-radius', 'background-color', 'box-shadow']) })
    options.forEach((o, i) => {
      const row = document.createElement('div')
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', String(o.selected))
      set(row, { position: 'absolute', left: round(rects[i].left - left - n('border-left-width')), top: round(rects[i].top - top - n('border-top-width')), width: round(rects[i].width), height: round(rects[i].height), 'box-sizing': 'border-box', display: 'flex', ...copy(getComputedStyle(o), [...TEXT, ...BOX]) })
      for (const kid of o.childNodes) {
        const twin = kid.cloneNode(true)
        if (kid.nodeType === 1) {
          const from = [kid, ...kid.querySelectorAll('*')], to = [twin, ...twin.querySelectorAll('*')]
          from.forEach((x, k) => {
            const cs = getComputedStyle(x)
            if (x.localName === 'path') return
            set(to[k], x.namespaceURI === 'http://www.w3.org/2000/svg' ? copy(cs, ['margin-top', 'flex-shrink', 'color', 'height']) : { display: cs.display, margin: cs.margin, ...copy(cs, [...TEXT, ...BOX]) })
          })
        }
        row.append(twin)
      }
      if (o.selected) {
        const tick = document.createElement('span')
        set(tick, { order: '1', 'margin-left': 'auto', ...copy(getComputedStyle(o, '::checkmark'), ['width', 'height', 'flex-shrink', 'background-image', 'background-size', 'background-position', 'background-repeat']) })
        row.append(tick)
      }
      list.append(row)
    })
    const hide = document.createElement('style')
    hide.textContent = '.ds-live { visibility: hidden !important }'
    document.head.append(hide)
    document.body.append(list)
    open.classList.add('is-open')
    const real = document.querySelector.bind(document)
    document.querySelector = s => (s === 'select:open' ? null : real(s))
  })
}
