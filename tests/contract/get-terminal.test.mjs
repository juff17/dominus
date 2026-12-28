import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { REPO, sandbox } from '../harness.mjs'

const CURL = `#!/usr/bin/env bash
from=latest.json
[[ "$*" == *dominus.tar.gz ]] && from=dominus.tar.gz
while (($#)); do
  if [[ $1 == -o ]]; then exec cp "$SITE/$from" "$2"; fi
  shift
done
exec cat "$SITE/$from"
`
const INSTALL = `#!/usr/bin/env bash
echo 'your name?'
read -r name
echo "name=[$name]"
`

test('curl | bash: the installer’s questions are answered from the terminal, because stdin is the script itself', async t => {
  const box = sandbox('get-terminal')
  t.after(() => box.cleanup())
  const at = path => join(box.root, path)
  chmodSync(box.write('bin/curl', CURL), 0o755)
  box.write('dominus-1.2.3/VERSION', '1.2.3\n')
  chmodSync(box.write('dominus-1.2.3/install.sh', INSTALL), 0o755)
  const packed = spawnSync('tar', ['-czf', at('dominus.tar.gz'), '-C', box.root, 'dominus-1.2.3'], { encoding: 'utf8' })
  assert.equal(packed.status, 0, packed.stderr)
  const sha256 = createHash('sha256').update(readFileSync(at('dominus.tar.gz'))).digest('hex')
  box.write('latest.json', JSON.stringify({ version: '1.2.3', url: 'https://acme.example/dominus.tar.gz', sha256 }, null, 2))
  const env = { ...box.env, PATH: `${at('bin')}:${box.env.PATH}`, DOMINUS_HOME: at('installed'), SITE: box.root }
  const bridge = join(REPO, 'desktop', 'src', 'main', 'ptybridge.py')
  const child = spawn('python3', ['-I', bridge, 'sh', '-c', 'cat "$1" | bash', 'sh', join(REPO, 'install', 'get.sh')], { env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], timeout: 30_000, killSignal: 'SIGKILL' })
  let said = ''
  let isAnswered = false
  child.stderr.on('data', d => (said += d))
  child.stdout.on('data', d => {
    said += d
    if (isAnswered || !said.includes('your name?')) return
    isAnswered = true
    child.stdin.write('typed by hand\n')
  })
  const code = await new Promise(done => child.on('close', done))
  assert.equal(code, 0, said)
  assert.match(said, /name=\[typed by hand\]/, 'install/get.sh must run install.sh with its stdin from /dev/tty')
})
