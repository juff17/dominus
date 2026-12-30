import { isRecord } from '../../core/json.ts'

const MOUSE = ['mousePressed', 'mouseReleased', 'mouseMoved', 'mouseWheel'] as const
const BUTTONS = ['none', 'left', 'middle', 'right', 'back', 'forward'] as const
const MOST_TEXT = 100_000
const MOST_SIDE = 8192

export type Size = { width: number; height: number; pixelWidth: number; pixelHeight: number }

export type Input =
  | { type: 'mouse'; event: (typeof MOUSE)[number]; x: number; y: number; button: (typeof BUTTONS)[number]; buttons: number; clickCount: number; modifiers: number; deltaX: number; deltaY: number }
  | { type: 'key'; isDown: boolean; key: string; code: string; keyCode: number; modifiers: number }
  | { type: 'text'; text: string }
  | { type: 'navigate'; url: string }
  | { type: 'back' | 'forward' | 'reload' }
  | { type: 'tab'; id: string }
  | { type: 'dialog'; isAccepted: boolean }
  | ({ type: 'size' } & Size)

const num = (v: unknown, min: number, max: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : 0)
const str = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '')
const side = (v: unknown): number => Math.round(num(v, 0, MOST_SIDE))

export function webAddress(typed: string): string | null {
  const said = typed.trim()
  if (!said || /\s/.test(said)) return null
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?([/?#]|$)/i.test(said)
  const full = said === 'about:blank' || /^https?:\/\//i.test(said) ? said : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(said) ? '' : `${isLocal ? 'http' : 'https'}://${said}`
  return full && URL.canParse(full) ? full : null
}

export function readInput(v: unknown): Input | null {
  if (!isRecord(v)) return null
  switch (v.type) {
    case 'mouse': {
      const event = MOUSE.find(m => m === v.event)
      if (!event) return null
      return { type: 'mouse', event, x: num(v.x, 0, MOST_SIDE), y: num(v.y, 0, MOST_SIDE), button: BUTTONS.find(b => b === v.button) ?? 'none', buttons: num(v.buttons, 0, 31), clickCount: num(v.clickCount, 0, 3), modifiers: num(v.modifiers, 0, 15), deltaX: num(v.deltaX, -MOST_SIDE, MOST_SIDE), deltaY: num(v.deltaY, -MOST_SIDE, MOST_SIDE) }
    }
    case 'key':
      return { type: 'key', isDown: v.isDown === true, key: str(v.key, 32), code: str(v.code, 32), keyCode: num(v.keyCode, 0, 255), modifiers: num(v.modifiers, 0, 15) }
    case 'text': {
      const text = str(v.text, MOST_TEXT)
      return text ? { type: 'text', text } : null
    }
    case 'navigate': {
      const url = webAddress(str(v.url, 4000))
      return url ? { type: 'navigate', url } : null
    }
    case 'back':
    case 'forward':
    case 'reload':
      return { type: v.type }
    case 'tab':
      return { type: 'tab', id: str(v.id, 100) }
    case 'dialog':
      return { type: 'dialog', isAccepted: v.isAccepted === true }
    case 'size': {
      const size = { width: side(v.width), height: side(v.height), pixelWidth: side(v.pixelWidth), pixelHeight: side(v.pixelHeight) }
      return size.width && size.height && size.pixelWidth && size.pixelHeight ? { type: 'size', ...size } : null
    }
    default:
      return null
  }
}

const COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', x: 'cut', z: 'undo', y: 'redo' }
const CTRL = 2
const META = 4
const ALT = 1
const SHIFT = 8

export function keyEvent(k: Extract<Input, { type: 'key' }>): Record<string, unknown> {
  const isCommand = Boolean(k.modifiers & (CTRL | META))
  const text = k.key === 'Enter' ? '\r' : [...k.key].length === 1 && !isCommand && !(k.modifiers & ALT) ? k.key : ''
  const command = isCommand && k.key.toLowerCase() === 'z' && k.modifiers & SHIFT ? 'redo' : COMMANDS[k.key.toLowerCase()]
  return {
    type: !k.isDown ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown',
    key: k.key,
    code: k.code,
    windowsVirtualKeyCode: k.keyCode,
    nativeVirtualKeyCode: k.keyCode,
    modifiers: k.modifiers,
    ...(k.isDown && text ? { text, unmodifiedText: text } : {}),
    ...(k.isDown && isCommand && command ? { commands: [command] } : {}),
  }
}
