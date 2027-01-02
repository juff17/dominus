import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpuMs } from '../../../tests/cpu.ts'
import { costBook } from './cost.ts'

const COST = { cores: 8, memory: 2_000_000_000 }
const NONE = { cores: 0, memory: 0 }
const REPO = '/home/jd/gizmo'

function taught(runs: readonly [command: string, isHeavy: boolean, cwd?: string][], times = 3) {
  const book = costBook()
  for (let i = 0; i < times; i++) for (const [c, heavy, cwd = REPO] of runs) book.learn(c, cwd, heavy, heavy ? COST : NONE)
  return book
}
const isHeavy = (book: ReturnType<typeof costBook>, command: string, cwd = REPO): boolean => book.guess(command, cwd).isHeavy

test('a command never seen is taken as light', () => {
  assert.equal(isHeavy(costBook(), 'zig build test'), false)
  assert.equal(isHeavy(costBook(), ''), false)
})

test('a command that was heavy is expected to be again, at the same cost, in any language', () => {
  for (const c of ['npm test', 'cargo test --all', './gradlew check', 'uv run pytest', 'mix test', 'make -j8']) {
    const guess = taught([[c, true]]).guess(c, REPO)
    assert.equal(guess.isHeavy, true, c)
    assert.deepEqual(guess.cost, COST, c)
  }
})

test('what one repo taught helps in another', () => {
  assert.equal(isHeavy(taught([['cargo test --all', true]]), 'cargo test --all', '/home/jd/other'), true)
})

test('numbers, commit ids, temporary paths and worktrees make no new command', () => {
  const keys = (command: string, cwd = REPO) => Object.keys(taught([[command, true, cwd]]).saved()).sort()
  const same = keys('make check --jobs 8 --at 1a2b3c4d5 --out /tmp/a1/x')
  assert.deepEqual(keys('make check --jobs 4 --at 99ffee001 --out /tmp/b2/y', `${REPO}/.claude/worktrees/eng-1`), same)
  assert.notDeepEqual(keys('make check --jobs 8 --at 1a2b3c4d5 --out /srv/x'), same)
  assert.notDeepEqual(keys('make check --jobs 8 --at 1a2b3c4d5 --out /tmp/a1/x', '/home/jd/other'), same)
})

test('the closest match wins: one light script stays light when its siblings are heavy', () => {
  const book = taught([['npm run test', true], ['npm run lint', false]], 6)
  assert.equal(isHeavy(book, 'npm run test'), true)
  assert.equal(isHeavy(book, 'npm run lint'), false)
})

test('in a chain only the likeliest part is blamed, so cd and tail stay light', () => {
  const book = taught([['cd /srv/app', false], ['tail -5', false], ['ls | tail -5', false], ['cd /srv/app && make check | tail -5', true]], 5)
  assert.equal(isHeavy(book, 'cd /srv/app && ls | tail -5'), false)
  assert.equal(isHeavy(book, 'make check'), true)
  assert.equal(isHeavy(book, 'FORCE=1 make check; echo done'), true)
})

test('words in quotes or a heredoc are not commands', () => {
  const book = taught([['make check', true]])
  assert.equal(isHeavy(book, 'echo "first; make check"'), false)
  assert.equal(isHeavy(book, "cat > a.txt <<'EOF'\nmake check\nEOF"), false)
})

test('what only looks like a heredoc hides no command', () => {
  const book = taught([['make check', true]])
  assert.equal(isHeavy(book, 'cat <<< word\nmake check\nword'), true)
  assert.equal(isHeavy(book, 'echo $((1 <<n))\nmake check'), true)
})

test('a command made to be slow to read is read at once', () => {
  const spent = cpuMs(() => {
    for (const c of [`: <<${'a'.repeat(9000)}${'\n'.repeat(10_000)}`, '/'.repeat(20_000), `${'<<a '.repeat(5000)}`, `${'<<a\n'.repeat(5000)}a`]) costBook().guess(c, REPO)
  })
  assert.ok(spent < 1000, `${spent} ms`)
})

test('a command that became light is soon taken as light', () => {
  const book = taught([['npm test', true]], 5)
  for (let i = 0; i < 8; i++) book.learn('npm test', REPO, false, NONE)
  assert.equal(isHeavy(book, 'npm test'), false)
})

test('what was learned is saved with no word of any command in it, and read back', () => {
  const book = taught([['deploy --password hunter2', true]])
  const saved = JSON.stringify(book.saved())
  assert.doesNotMatch(saved, /hunter2|deploy|gizmo/)
  assert.equal(isHeavy(costBook(JSON.parse(saved)), 'deploy --password hunter2'), true)
})

test('a broken file is read as far as it makes sense', () => {
  for (const kept of [undefined, null, [], 'x', { a: 1, b: [1, 2], c: ['x', 1, 1, 1], d: [-1, 1, 1, 1] }]) assert.deepEqual(costBook(kept).saved(), {})
})
