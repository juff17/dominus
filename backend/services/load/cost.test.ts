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

test('a heavy command is known inside what only runs it, and learned through it', () => {
  const wrapped = [
    'timeout 60 make check', 'timeout -k 5 -s KILL 1m make check', 'timeout --signal KILL 60 make check', '/usr/bin/time -p make check', 'nice -n 10 make check', 'sudo -u ci make check', 'env -u HOME CI=1 make check', 'nohup make check', 'command make check', 'exec make check', 'setsid make check', 'stdbuf -o L make check', 'xvfb-run -a make check',
    'for i in 1 2; do make check; done', 'if make check; then echo ok; fi', 'while ! make check; do sleep 1; done', '{ make check; }', 'until make check; do sleep 1; done', 'if false; then exit; elif make check; then exit; else exit; fi', 'if false; then exit; else make check; fi', 'timeout 60 \\\n  make check',
    'bash -c "make check"', "sh -c 'cd app && make check'", '/bin/bash -l -c "make check" 2>&1', 'bash -euo pipefail -c "make check"', 'bash --login -c "make check"', '(cd app) && bash -c "make check"', 'timeout 60 bash -lc "make check"', 'env CI=1 timeout 60 nice make check',
  ]
  const book = taught([['make check', true]])
  for (const c of wrapped) {
    assert.equal(isHeavy(book, c), true, c)
    assert.equal(isHeavy(taught([[c, true]]), 'make check'), true, `learned from ${c}`)
  }
})

test('a wrapper is not blamed for what it ran, and a command run elsewhere is its own', () => {
  const book = taught([['timeout 60 make check', true], ['bash -c "make check"', true]], 5)
  for (const c of ['timeout 60 git status', 'bash -c "git status"', 'bash deploy.sh', 'docker exec web sh -c "make check"', 'docker exec $(docker ps -qf name=web) sh -c "make check"', 'docker exec web \\\n  sh -c "make check"', 'command -v make', 'command -V make', 'ssh host bash -c "make check"', 'timeout 60', 'echo bash -c "make check"']) assert.equal(isHeavy(book, c), false, c)
})

test('small shell commands take no blame beside another command, and are learned when alone', () => {
  const small = [
    '. ./env', '[ -f a ]', '[[ -f a ]]', 'break', 'case a in', 'cat a', 'cd /srv', 'continue', 'done', 'echo done', 'esac', 'exit 1', 'export A=1', 'false', 'fi', 'for i in 1 2', 'grep x', 'head -5', 'kill 1', 'local a', 'ls', 'mkdir a', 'printf x', 'pwd', 'read a', 'return 1', 'set -e',
    'sleep 1', 'sort', 'source a', 'tail -5', 'tee a', 'test -f a', 'trap x EXIT', 'true', 'uniq', 'unset A', 'wait', 'wc -l',
  ]
  for (const c of small) {
    const book = taught([[`./slow; ${c}`, true]])
    assert.equal(isHeavy(book, './slow'), true, c)
    assert.equal(isHeavy(book, c), false, c)
    assert.equal(isHeavy(taught([[c, true]]), c), true, `${c} alone`)
  }
})

test('a redirect is no command of its own and takes no blame', () => {
  for (const c of ['make check 2>&1', 'make check &> out.txt', 'make check >& out.txt', 'make check 2>&1 | tail -5']) {
    const book = taught([[c, true]])
    assert.equal(isHeavy(book, 'make check'), true, c)
    assert.equal(isHeavy(book, 'git status 2>&1'), false, c)
  }
  for (const c of ['make check 2>&1', 'make check &>out.txt', 'make check >out.txt']) assert.deepEqual(taught([[c, true]]).saved(), taught([['make check', true]]).saved(), c)
  assert.equal(isHeavy(taught([['make check', true]]), 'sleep 1 & make check'), true)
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
    for (const c of [`: <<${'a'.repeat(9000)}${'\n'.repeat(10_000)}`, '/'.repeat(20_000), `${'<<a '.repeat(5000)}`, `${'<<a\n'.repeat(5000)}a`, 'timeout '.repeat(5000), `${'bash -c "'.repeat(3000)}`, `sh -c "${'\' '.repeat(3000)}`, `sh -c '${'" ; '.repeat(3000)}'`, ' /a'.repeat(7000)]) costBook().guess(c, REPO)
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
