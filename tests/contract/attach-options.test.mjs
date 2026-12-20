import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { CONF, REPO } from '../harness.mjs'

const { BRIEF_LABEL, UNTILS, WATCH_KEYS, attachLine } = await import(join(CONF, 'services', 'monitors', 'attach.ts'))
const SKILL = readFileSync(join(REPO, 'plugins', 'dominus', 'skills', 'pr-babysit', 'SKILL.md'), 'utf8')
const WHY = "attachLine writes a phrase the pr-babysit skill doesn't describe. Change plugins/dominus/skills/pr-babysit/SKILL.md with it, because the skill reads these words from the prompt and ignores ones it doesn't know."

const described = phrase => assert.ok(SKILL.includes(`\`${phrase}\``), `${WHY} Missing: ${phrase}`)

function everyLine() {
  const lines = []
  for (let mask = 0; mask < 2 ** WATCH_KEYS.length; mask++) {
    const watch = Object.fromEntries(WATCH_KEYS.map((k, i) => [k, (mask & (1 << i)) !== 0]))
    for (const until of UNTILS) lines.push(attachLine({ watch, until }))
  }
  return lines
}

test('every phrase attachLine writes is one the pr-babysit skill describes, so the babysitter acts on all of it', () => {
  described('Attach options')
  described(BRIEF_LABEL)
  const switchable = WATCH_KEYS.filter(k => k !== 'ping').length
  for (const line of everyLine()) {
    const body = line.match(/^Attach options: (.+)\.$/)?.[1]
    assert.ok(body, `${WHY} Not an Attach options line: ${line}`)
    const parts = body.split('; ')
    const skipped = parts.find(p => p.startsWith('skip '))?.slice('skip '.length).split(', ') ?? []
    for (const part of parts) {
      if (part.startsWith('watch ')) {
        const watched = part.slice('watch '.length).split(', ')
        if (watched.join() === 'nothing') assert.equal(skipped.length, switchable, `${WHY} ${line}`)
        else for (const item of watched) described(`skip ${item}`)
      } else if (part.startsWith('skip ')) {
        for (const item of skipped) described(`skip ${item}`)
      } else {
        described(part)
      }
    }
  }
})
