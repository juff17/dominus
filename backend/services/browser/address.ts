export function webAddress(typed: string): string | null {
  const said = typed.trim()
  if (!said || /\s/.test(said)) return null
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i.test(said)
  const full = said === 'about:blank' || /^https?:\/\//i.test(said) ? said : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(said) ? '' : `${isLocal ? 'http' : 'https'}://${said}`
  return full && URL.canParse(full) ? full : null
}
