import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BWRAP, BWRAP_PROFILE, BWRAP_SETTINGS, type HostFiles, bwrapAllowed, sandboxHostRefusal } from './sandbox-host.ts'

const RESTRICT = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns'
const SET_UP = {
  [RESTRICT]: '1\n',
  [BWRAP_PROFILE]: `profile dominus-bwrap "${BWRAP}" flags=(unconfined) {\n  userns,\n}\n`,
  [BWRAP_SETTINGS]: JSON.stringify({ sandbox: { bwrapPath: BWRAP } }),
}

function host(files: Record<string, string>, bins = ['/usr/bin/bwrap', '/usr/bin/socat', BWRAP]): HostFiles {
  return { read: p => files[p] ?? '', executable: p => bins.includes(p), path: '/usr/local/bin:/usr/bin' }
}

test('without the userns restriction the system bwrap is enough', () => {
  assert.equal(bwrapAllowed(host({ [RESTRICT]: '0\n' }, [])), true)
  assert.equal(bwrapAllowed(host({})), true, 'no AppArmor at all')
  assert.equal(sandboxHostRefusal(false, host({ [RESTRICT]: '0\n' })), null)
})

test('under the restriction the copy, its profile and the managed bwrapPath are all needed', () => {
  assert.equal(bwrapAllowed(host(SET_UP)), true)
  assert.equal(bwrapAllowed(host(SET_UP, ['/usr/bin/bwrap', '/usr/bin/socat'])), false, 'no copy')
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_PROFILE]: '' })), false, 'no profile')
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_SETTINGS]: '{ "sandbox": { "bwrapPath": "/usr/bin/bwrap" } }' })), false, 'another bwrapPath')
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_SETTINGS]: 'not json' })), false, 'a broken drop-in')
})

test('a sandboxed start is refused with what to run, unless local sockets keep the seccomp helper out', () => {
  const restricted = host({ [RESTRICT]: '1\n' })
  assert.match(sandboxHostRefusal(false, restricted) ?? '', /AppArmor.*\.\/install\.sh.*Allow local sockets/)
  assert.equal(sandboxHostRefusal(true, restricted), null, 'with sockets open the seccomp helper never runs')
  assert.equal(sandboxHostRefusal(false, host(SET_UP)), null)
})

test('missing packages are named before AppArmor', () => {
  assert.match(sandboxHostRefusal(true, host(SET_UP, ['/usr/bin/socat'])) ?? '', /needs bubblewrap, which/)
  assert.match(sandboxHostRefusal(false, host({ [RESTRICT]: '1\n' }, [])) ?? '', /needs bubblewrap and socat/)
})
