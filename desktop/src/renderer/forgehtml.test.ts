import assert from 'node:assert/strict'
import { test } from 'node:test'

import { forgeMarkdown } from './forgehtml.ts'
import { blocks, inline } from './markdown.ts'

test('forgeMarkdown: drops HTML comments, even unclosed ones', () => {
  assert.equal(forgeMarkdown('<!-- bot:meta {"a":1} -->\nLooks good.\n<!---\nhidden\n--->'), 'Looks good.')
  assert.equal(forgeMarkdown('Keep this\n<!-- never closed\nhidden'), 'Keep this')
})

test('forgeMarkdown: headings, bold, italics, links, images and line breaks become Markdown', () => {
  const md = forgeMarkdown('<h3>Summary</h3><p>Use <b>this</b> and <em>that</em>.<br>See <a href="https://x.test/a b">the docs</a> <img alt="badge" src="https://x.test/b.svg"></p><a href="/rel">local</a>')
  assert.equal(md, '### Summary\n\nUse **this** and *that*.\nSee [the docs](https://x.test/a%20b) badge\n\nlocal')
})

test('forgeMarkdown: details and summary show the summary bold and the content after it', () => {
  const md = forgeMarkdown('<details>\n<summary><b>Prompt for agents</b></summary>\n\nFix `a<b>` first.\n</details>')
  assert.equal(md, '**Prompt for agents**\n\nFix `a<b>` first.')
})

test('forgeMarkdown: HTML tables, lists, pre and blockquote', () => {
  assert.equal(forgeMarkdown('<table><thead><tr><th>File</th><th>Note</th></tr></thead><tbody><tr><td><code>a.ts</code> a|b</td><td>one<br>two</td></tr></tbody></table>'), '| File | Note |\n| --- | --- |\n| `a.ts` a\\|b | one two |')
  assert.equal(forgeMarkdown('<ul>\n  <li>one</li>\n  <li>two</li>\n</ul>'), '- one\n- two')
  assert.equal(forgeMarkdown('<pre><code>if (a &lt; b) {}\n</code></pre>'), '```\nif (a < b) {}\n```')
  assert.equal(forgeMarkdown('<blockquote>quoted\nline</blockquote>'), '> quoted\n> line')
})

test('forgeMarkdown: leaves code, unknown tags and entities in code alone', () => {
  const md = ['Return `Array<string>` not Map<K, V>.', '```html', '<!-- kept -->', '<h3>kept</h3>', '```', 'a &amp; b &#x2713;'].join('\n')
  assert.equal(forgeMarkdown(md), ['Return `Array<string>` not Map<K, V>.', '', '```html', '<!-- kept -->', '<h3>kept</h3>', '```', '', 'a & b ✓'].join('\n'))
  assert.equal(forgeMarkdown('Escape `&lt;b&gt;` here'), 'Escape `&lt;b&gt;` here')
})

test('blocks: consecutive > lines make one quote block holding their Markdown', () => {
  assert.deepEqual(blocks('> **a**\n> - b\nafter'), [
    { t: 'quote', v: '**a**\n- b' },
    { t: 'p', lines: [[{ t: 'text', v: 'after' }]] },
  ])
})

test('inline: _underscores_ italicize but snake_case stays text', () => {
  assert.deepEqual(inline('_Major_ in my_var_name'), [
    { t: 'i', c: [{ t: 'text', v: 'Major' }] },
    { t: 'text', v: ' in my_var_name' },
  ])
})

test('a comment holding the characters it marks its own places with shows without them, and never loops', () => {
  assert.equal(forgeMarkdown('`\uE0020\uE003`'), '`0`')
  assert.equal(forgeMarkdown('a \uE00299\uE003 b'), 'a 99 b')
  assert.equal(forgeMarkdown('`a` &#xE002;0&#xE003;'), '`a` 0')
})

test('an entity named like something every object has stays as written', () => {
  assert.equal(forgeMarkdown('&constructor; &toString; &amp;'), '&constructor; &toString; &')
})

test('forgeMarkdown: a GitLab suggestion and a longer fence stay whole', () => {
  const md = '```suggestion:-0+0\n<b>kept</b>\n```'
  assert.equal(forgeMarkdown(md), md)
  const nested = '````md\n```html\n<b>kept</b>\n```\n<i>kept</i>\n````'
  assert.equal(forgeMarkdown(nested), nested)
})

test('forgeMarkdown: a comment left open mid-line stays, and a picture with no words says it is one', () => {
  assert.equal(forgeMarkdown('A bare <!-- opens a comment\n\nRead this'), 'A bare <!-- opens a comment\n\nRead this')
  assert.equal(forgeMarkdown('a <!-- gone --> b <!-- kept\n  <!-- to the end\nhidden'), 'a  b <!-- kept')
  assert.equal(forgeMarkdown('<img src="https://x.test/a.png">'), 'Image')
})

test('forgeMarkdown: a video shows as a link, in a table too, because its tag alone would leave nothing', () => {
  const video = '<video src="https://x.test/flow.mp4" controls></video>'
  assert.equal(forgeMarkdown(`Saving ${video}`), 'Saving [Video](https://x.test/flow.mp4)')
  assert.equal(forgeMarkdown(`<table><tr><td>${video}</td></tr></table>`), '| [Video](https://x.test/flow.mp4) |')
  assert.equal(forgeMarkdown('<video src="javascript:alert(1)"></video>'), 'Video')
})

test('tags that are never closed don’t freeze the app, however many there are', () => {
  for (const name of ['code', 'pre', 'a', 'b', 'table', 'h2', 'summary', 'blockquote']) {
    const started = performance.now()
    assert.equal(forgeMarkdown(`<${name}><tr><td>one</td></tr></${name}>${`<${name}>`.repeat(60_000)}`).includes('one'), true, name)
    const ms = performance.now() - started
    assert.ok(ms < 1500, `${name} took ${Math.round(ms)} ms`)
  }
})
