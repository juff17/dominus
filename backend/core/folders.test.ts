import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { foldersIn } from './folders.ts'

const root = mkdtempSync(join(tmpdir(), 'dominus-folders-'))
after(() => rmSync(root, { recursive: true, force: true }))

test('lists subfolders by name, with repos and folders that hold more marked', () => {
  const dir = join(root, 'projects')
  mkdirSync(join(dir, 'web', '.git'), { recursive: true })
  mkdirSync(join(dir, 'Api', 'src'), { recursive: true })
  mkdirSync(join(dir, '.cache'))
  writeFileSync(join(dir, 'notes.md'), '')
  symlinkSync(join(dir, 'Api'), join(dir, 'link'))
  symlinkSync(join(dir, 'gone'), join(dir, 'broken'))
  symlinkSync(join(dir, 'loop'), join(dir, 'loop'))
  assert.deepEqual(foldersIn(dir), {
    exists: true,
    isReadable: true,
    folders: [
      { name: '.cache', isRepoRoot: false, hasFolders: false },
      { name: 'Api', isRepoRoot: false, hasFolders: true },
      { name: 'link', isRepoRoot: false, hasFolders: true },
      { name: 'web', isRepoRoot: true, hasFolders: false },
    ],
  })
})

test('a missing folder, a file and a relative path are not there', () => {
  const none = { exists: false, isReadable: false, folders: [] }
  writeFileSync(join(root, 'file'), '')
  assert.deepEqual(foldersIn(join(root, 'nowhere')), none)
  assert.deepEqual(foldersIn(join(root, 'file')), none)
  assert.deepEqual(foldersIn(join(root, 'file', 'deeper')), none)
  assert.deepEqual(foldersIn('projects'), none)
})

test('a folder that can’t be read says so', { skip: process.getuid?.() === 0 && 'root reads every folder' }, () => {
  const dir = join(root, 'locked')
  mkdirSync(dir)
  chmodSync(dir, 0o000)
  try {
    assert.deepEqual(foldersIn(dir), { exists: true, isReadable: false, folders: [] })
    assert.deepEqual(foldersIn(join(dir, 'deeper')), { exists: true, isReadable: false, folders: [] })
  } finally {
    chmodSync(dir, 0o755)
  }
})

test('lists files beside the folders when asked, every file or only the ones that run', () => {
  const dir = join(root, 'bin')
  mkdirSync(join(dir, 'share'), { recursive: true })
  writeFileSync(join(dir, 'kitty'), '')
  chmodSync(join(dir, 'kitty'), 0o755)
  writeFileSync(join(dir, 'README'), '')
  writeFileSync(join(dir, '.hidden'), '')
  symlinkSync(join(dir, 'kitty'), join(dir, 'term'))
  symlinkSync(join(dir, 'gone'), join(dir, 'broken'))
  const folders = [{ name: 'share', isRepoRoot: false, hasFolders: false }]
  assert.deepEqual(foldersIn(dir, 'any'), { exists: true, isReadable: true, folders, files: [{ name: '.hidden' }, { name: 'kitty' }, { name: 'README' }, { name: 'term' }] })
  assert.deepEqual(foldersIn(dir, 'exec'), { exists: true, isReadable: true, folders, files: [{ name: 'kitty' }, { name: 'term' }] })
  assert.equal(foldersIn(dir).files, undefined)
  assert.deepEqual(foldersIn(join(root, 'nowhere'), 'any'), { exists: false, isReadable: false, folders: [], files: [] })
})
