import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const stub = name => pathToFileURL(join(import.meta.dirname, name)).href
const STUBS = new Map([['electron', stub('electron.mjs')], ['node:child_process', stub('child-process.mjs')]])

registerHooks({
  resolve(specifier, context, next) {
    const isApp = context.parentURL !== undefined && !context.parentURL.includes('/tests/')
    const url = isApp ? STUBS.get(specifier) : undefined
    return url ? { url, shortCircuit: true } : next(specifier, context)
  },
})
