import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BWRAP, BWRAP_PROFILE, BWRAP_SETTINGS, type HostFiles, bwrapAllowed, nestedUsernsBlocked, sandboxHostRefusal } from './sandbox-host.ts'

const APPARMOR = '/sys/module/apparmor/parameters/enabled'
const SYSTEM = ['/usr/bin/bwrap', '/usr/bin/socat', '/usr/bin/unshare']
const SET_UP = {
  [APPARMOR]: 'Y\n',
  [BWRAP_PROFILE]: `profile dominus-bwrap "${BWRAP}" flags=(unconfined) {\n  userns,\n}\n`,
  [BWRAP_SETTINGS]: JSON.stringify({ sandbox: { bwrapPath: BWRAP } }),
}

// `nested` lists the bwraps that can make the nested user namespace, as AppArmor has them loaded.
function host(files: Record<string, string>, bins = [...SYSTEM, BWRAP], nested: string[] = [BWRAP]): HostFiles {
  return {
    read: p => files[p] ?? '',
    executable: p => bins.includes(p),
    path: '/usr/local/bin:/usr/bin',
    runs: (cmd, args) => args.includes('/usr/bin/unshare') && args.includes('--map-root-user') && nested.includes(cmd),
  }
}

test('a system bwrap that can make the nested namespace is enough', () => {
  const free = host({ [APPARMOR]: 'Y\n' }, SYSTEM, ['/usr/bin/bwrap'])
  assert.equal(nestedUsernsBlocked(free), false)
  assert.equal(bwrapAllowed(free), true)
  assert.equal(sandboxHostRefusal(false, free), null)
})

test('a system bwrap that can’t is blocked whatever the userns sysctl says, as on Kubuntu 26.04', () => {
  const kubuntu = host({ [APPARMOR]: 'Y\n', '/proc/sys/kernel/apparmor_restrict_unprivileged_userns': '0\n' }, SYSTEM)
  assert.equal(nestedUsernsBlocked(kubuntu), true)
  assert.equal(bwrapAllowed(kubuntu), false)
  assert.match(sandboxHostRefusal(false, kubuntu) ?? '', /AppArmor/)
})

test('with nothing to try it with yet, any AppArmor counts as blocked', () => {
  assert.equal(nestedUsernsBlocked(host({ [APPARMOR]: 'Y\n' }, [])), true, 'before bubblewrap is installed')
  assert.equal(nestedUsernsBlocked(host({ [APPARMOR]: 'Y\n' }, ['/usr/bin/bwrap'], ['/usr/bin/bwrap'])), true, 'no unshare to try it with')
  assert.equal(nestedUsernsBlocked(host({}, [])), false, 'no AppArmor at all')
  assert.equal(nestedUsernsBlocked(host({ [APPARMOR]: 'N\n' }, [])), false, 'AppArmor turned off')
})

test('with the system bwrap blocked, the copy, the managed bwrapPath and a copy that works are all needed', () => {
  assert.equal(bwrapAllowed(host(SET_UP)), true)
  assert.equal(bwrapAllowed(host(SET_UP, SYSTEM)), false, 'no copy')
  assert.equal(bwrapAllowed(host(SET_UP, undefined, [])), false, 'a copy whose profile AppArmor didn’t load')
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_SETTINGS]: '{ "sandbox": { "bwrapPath": "/usr/bin/bwrap" } }' })), false, 'another bwrapPath')
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_SETTINGS]: 'not json' })), false, 'a broken drop-in')
})

test('without unshare to try the copy with, its profile on disk counts', () => {
  const bins = ['/usr/bin/bwrap', '/usr/bin/socat', BWRAP]
  assert.equal(bwrapAllowed(host(SET_UP, bins, [])), true)
  assert.equal(bwrapAllowed(host({ ...SET_UP, [BWRAP_PROFILE]: '' }, bins, [])), false)
})

test('a sandboxed start is refused with what to run, unless local sockets keep the seccomp helper out', () => {
  const blocked = host({ [APPARMOR]: 'Y\n' }, SYSTEM)
  assert.match(sandboxHostRefusal(false, blocked) ?? '', /AppArmor.*~\/\.local\/share\/dominus\/current\/install\.sh.*Allow local sockets/)
  assert.equal(sandboxHostRefusal(true, blocked), null, 'with sockets open the seccomp helper never runs')
  assert.equal(sandboxHostRefusal(false, host(SET_UP)), null)
})

test('missing packages are named before AppArmor', () => {
  assert.match(sandboxHostRefusal(true, host(SET_UP, ['/usr/bin/socat'])) ?? '', /needs bubblewrap, which/)
  assert.match(sandboxHostRefusal(false, host({ [APPARMOR]: 'Y\n' }, [])) ?? '', /needs bubblewrap and socat/)
})
