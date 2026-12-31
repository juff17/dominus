import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { type FileHandle, open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { type Line, lineAt, lineStart, linesBefore, linesFrom } from './lines.ts'

async function fileOf(t: TestContext, text: string): Promise<{ file: FileHandle; size: number }> {
  const dir = mkdtempSync(join(tmpdir(), 'lines-'))
  const path = join(dir, 'talk.jsonl')
  writeFileSync(path, text)
  const file = await open(path, 'r')
  t.after(async () => {
    await file.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { file, size: Buffer.byteLength(text) }
}
const forward = async (file: FileHandle, size: number, piece?: number): Promise<Line[]> => (await Array.fromAsync(linesFrom(file, 0, size, piece))).flatMap(x => x.lines)
const backward = async (file: FileHandle, size: number): Promise<Line[]> => (await Array.fromAsync(linesBefore(file, size))).reverse().flat()

const LONG = '€ü'.repeat(1_000_000)
const TEXT = ['one', '', LONG, 'ü two', '€'.repeat(300), LONG.slice(1), 'three'].map(l => `${l}\n`).join('')
const LINES = TEXT.split('\n').filter(Boolean)

test('lines longer than a piece, and letters cut at its edge, come whole, forward and back, each with its place', async t => {
  const { file, size } = await fileOf(t, `${TEXT}half a li`)
  const all = await forward(file, size)
  assert.deepEqual(all.map(l => l.text), LINES)
  assert.deepEqual(await forward(file, size, 1000), all)
  assert.deepEqual(await backward(file, size), all)
  assert.deepEqual(await Promise.all(all.map(l => lineAt(file, l.at))), all)
  assert.deepEqual(await Promise.all(all.map(l => lineStart(file, l.at))), all.map(l => l.at))
  assert.equal(await lineStart(file, all[1].at + 1), all[2].at)
})

test('one very long line takes about as long as many short ones of the same size', async t => {
  const MB = 6
  const timed = async (text: string): Promise<number> => {
    const { file, size } = await fileOf(t, text)
    const started = performance.now()
    await forward(file, size, 1024)
    return performance.now() - started
  }
  const short = await timed(`${'x'.repeat(1023)}\n`.repeat(MB * 1024))
  const long = await timed(`${'x'.repeat(MB << 20)}\n`)
  assert.ok(long < short * 4 + 200, `${Math.round(long)} ms for one line, ${Math.round(short)} ms for many`)
})
