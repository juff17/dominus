import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keptForms } from './keptform.ts'
import { lossesNow } from './unsent.ts'

const shot = (n: number) => ({ n, path: `/tmp/${n}.png`, url: `blob:${n}` })
type Picks = { folder: string }
const kept = (isCounted?: (p: Partial<Picks>) => boolean) => {
  const gone: string[] = []
  const forms = keptForms<Picks>(images => void gone.push(...images.map(i => i.url)), 'starting it', isCounted)
  return { forms, form: forms.at(''), gone }
}

test('a form keeps its words and pictures until they are sent, and lets go of each picture once', () => {
  const { form, gone } = kept()
  form.type('Make it look like this')
  form.change(was => [...was, shot(1)])
  assert.deepEqual([form.text(), form.images().map(i => i.n), gone, lossesNow()], ['Make it look like this', [1], [], ['starting it']])
  form.sent('Make it look like this', form.images())
  form.leave()
  assert.deepEqual([form.text(), form.images(), gone, lossesNow()], ['', [], ['blob:1'], []])
})

test('what was added after it was sent stays', () => {
  const { form, gone } = kept()
  form.type('first')
  form.change(() => [shot(1)])
  const sent = form.images()
  form.type('second')
  form.change(was => [...was, shot(2)])
  form.sent('first', sent)
  assert.deepEqual([form.text(), form.images().map(i => i.n), gone], ['second', [2], ['blob:1']])
  form.sent('second', form.images())
})

test('what was picked stays as long as the words, or a picture, do', () => {
  const { form } = kept()
  form.pick({ folder: '~/api' })
  form.leave()
  assert.deepEqual(form.picks(), {})
  form.pick({ folder: '~/api' })
  form.type('Fix it')
  form.leave()
  assert.deepEqual(form.picks(), { folder: '~/api' })
  form.sent('Fix it')
  assert.deepEqual(form.picks(), { folder: '~/api' }, 'still open: another may follow')
  form.leave()
  assert.deepEqual(form.picks(), {})
})

test('a form that starts with words is written only once they differ, and goes back to them when it is sent', () => {
  const { forms } = kept()
  const given = forms.at('sort it', 'sort it')
  assert.deepEqual([given.text(), given.isWritten(), forms.lastWritten()], ['sort it', false, undefined])
  given.type('sort it by date')
  assert.deepEqual([given.isWritten(), forms.lastWritten(), forms.at('sort it', 'sort it').text()], [true, 'sort it', 'sort it by date'])
  given.sent('sort it by date')
  assert.deepEqual([given.text(), forms.lastWritten()], ['sort it', undefined])
})

test('words that lead nowhere without a pick aren’t asked about until it is made', () => {
  const { form } = kept(p => Boolean(p.folder))
  form.type('Mind the flaky test')
  assert.deepEqual([lossesNow(), form.isWritten()], [[], true])
  form.pick({ folder: '~/api' })
  assert.deepEqual(lossesNow(), ['starting it'])
  form.sent('Mind the flaky test')
})

test('a dropped form lets go of its words, picks and pictures', () => {
  const { form, gone } = kept()
  form.type('Not this')
  form.pick({ folder: '~/api' })
  form.change(() => [shot(1)])
  form.drop()
  assert.deepEqual([form.text(), form.picks(), form.images(), gone, lossesNow()], ['', {}, [], ['blob:1'], []])
})
