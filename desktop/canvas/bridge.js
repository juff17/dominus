(() => {
  const subs = { event: new Set(), ptyData: new Set(), ptyExit: new Set(), logs: new Set(), winList: new Set(), go: new Set(), max: new Set(), holders: new Set(), typeHere: new Set(), notices: new Set() }
  const on = k => cb => { subs[k].add(cb); return () => subs[k].delete(cb) }
  const fire = k => (...a) => { for (const f of [...subs[k]]) f(...a) }
  const ask = (...a) => window.__ds(...a)
  window.__fire = Object.fromEntries(Object.keys(subs).map(k => [k, fire(k)]))
  const revive = r => (r?.bytes ? { ...r, body: Uint8Array.from(atob(r.bytes), c => c.charCodeAt(0)) } : r)
  window.dominus = {
    call: (m, p, b, k) => ask('call', m, p, b, k).then(revive),
    upload: (p, _b, t) => ask('upload', p, t),
    onEvent: on('event'),
    pty: { open: (id, argv, cwd, cols, rows) => ask('pty', id, argv, cwd, cols, rows), write() {}, resize() {}, close() {}, onData: on('ptyData'), onExit: on('ptyExit') },
    logs: { open: (id, place) => void ask('logs', id, place), close() {}, onEvent: on('logs') },
    hub: { widgetFailed() {} },
    win: {
      minimize() {}, maximize() {}, close() {}, isMaximized: () => ask('win', 'isMaximized'), popOut: a => ask('win', 'popOut', a), list: () => ask('win', 'list'), onList: on('winList'),
      me: () => ask('win', 'me'), show() {}, closePopout() {}, showMain() {}, at() {}, onGo: on('go'), onMaximized: on('max'),
    },
    terminals: {
      holders: () => ask('win', 'holders'),
      take: (agentId, isShown, isForced) => void ask('take', agentId, isShown, isForced),
      drop() {}, type: () => Promise.resolve(''), typed() {}, onHolders: on('holders'), onTypeHere: on('typeHere'),
    },
    clipboard: { write() {}, image: () => ask('app', 'clipboardImage') },
    app: { notices: () => ask('app', 'notices'), onNotices: on('notices'), dismissUpdate() {}, releaseNotes: () => ask('app', 'releaseNotes'), update: () => ask('app', 'update'), restart: () => ask('app', 'restart') },
    open: { path: p => ask('open', 'path', p), reveal: p => ask('open', 'reveal', p), url: p => ask('open', 'url', p), editor: p => ask('open', 'editor', p), file: p => ask('open', 'file', p) },
  }
})()
