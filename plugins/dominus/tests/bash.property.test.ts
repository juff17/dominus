import assert from 'node:assert/strict'

import { fc, holds } from '../../../tests/property.ts'
import { LexError, Lexer, ShlexError, shlexSplit } from '../lib/ts/bash.ts'
import { fnmatchcase } from '../lib/ts/fnmatch.ts'

const SPECIAL = ['"', "'", '\\', '$', '`', '(', ')', '{', '}', '<<', '<<<', '>', '|', '&', ';', '\n', '\t', ' ', '*', '?', '[', ']', '!', '-', '#', 'EOF', '$(', '${', 'a', 'é', '/']
const text = fc.string({ unit: fc.constantFrom(...SPECIAL), maxLength: 12 })
const quoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

holds('quoted words read back exactly as bash would pass them', fc.property(fc.array(text, { minLength: 1, maxLength: 4 }), words => {
  const command = words.map(quoted).join(' ')
  assert.deepEqual(new Lexer(command).run().map(c => c.words), [words])
  assert.deepEqual(shlexSplit(command), words)
}))

holds('a quoted command after any separator is read as a command of its own', fc.property(text, text, fc.constantFrom(';', '&&', '||', '|', '&', '\n'), (first, second, separator) =>
  assert.deepEqual(new Lexer(`x ${quoted(first)} ${separator} y ${quoted(second)}`).run().map(c => c.words), [['x', first], ['y', second]]),
))

const noise = fc.string({ unit: fc.constantFrom(...SPECIAL), maxLength: 60 })

holds('any text is read, or refused with the lexer’s own error', fc.property(noise, command => {
  for (const [read, Refusal] of [[() => new Lexer(command).run(), LexError], [() => shlexSplit(command), ShlexError]] as const) {
    try {
      read()
    } catch (err) {
      assert.ok(err instanceof Refusal, String(err))
    }
  }
}))

const literal = (c: string): string => ('*?['.includes(c) ? `[${c}]` : c)
const letter = fc.constantFrom('a', 'b', 'z', '.', '-', '*', '?', '[', ']', '!', 'é')
const hidden: fc.Arbitrary<{ name: string; pattern: string }> = fc.oneof(
  letter.map(c => ({ name: c, pattern: literal(c) })),
  letter.map(c => ({ name: c, pattern: '?' })),
  fc.constantFrom('a', 'b', 'z').map(c => ({ name: c, pattern: '[a-z]' })),
  fc.constantFrom('a', 'b', 'z').map(c => ({ name: c, pattern: '[!0-9]' })),
  fc.string({ unit: letter, maxLength: 4 }).map(name => ({ name, pattern: '*' })),
)

holds('a file name is found however wildcards hide its letters, and not with a letter more', fc.property(fc.array(hidden, { maxLength: 8 }), parts => {
  const name = parts.map(p => p.name).join('')
  const pattern = parts.map(p => p.pattern).join('')
  assert.ok(fnmatchcase(name, pattern), `${pattern} misses ${name}`)
  assert.ok(!fnmatchcase(`${name}0`, `${pattern}1`))
  assert.ok(!fnmatchcase(name, `${[...name].map(literal).join('')}?`))
}))
