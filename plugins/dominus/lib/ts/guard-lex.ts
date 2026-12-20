import { type Command, LexError, Lexer } from './bash.ts'
import { logger } from './log.ts'

const LOG = logger('approval_guard')
let deep = false

export const markDeep = (): void => {
  deep = true
}

export function wentTooDeep(): boolean {
  const was = deep
  deep = false
  return was
}

export function commands(whole: string): [Command[], string] {
  let text = whole
  let rest = ''
  for (let round = 0; round < 8; round++) {
    try {
      return [new Lexer(text).run(), rest]
    } catch (e) {
      if (e instanceof LexError) {
        LOG.debug('command unparsable', { err: e })
        if (e.message === 'nested too deep') markDeep()
        const end = Math.max(0, e.at)
        const cut = (end > 0 ? text.lastIndexOf('\n', end - 1) : -1) + 1
        if (cut <= 0) return [[], text + rest]
        rest = text.slice(cut) + rest
        text = text.slice(0, cut)
      } else if (e instanceof RangeError) {
        LOG.debug('command unparsable', { err: e })
        return [[], text + rest]
      } else throw e
    }
  }
  return [[], text + rest]
}
