import { readFileSync } from 'node:fs'
import { dir } from '../../core/contract.ts'
import { type Proc, ofProcess, processes } from '../../core/procfs.ts'

const OLD = /\/services\/(?:monitors\/)?watchers\/(?:watch|pr)\.ts |\/watch_pr\.py /

const envOf = (pid: number): Record<string, string> => Object.fromEntries(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))

function savesHere(pid: number, folder: string, read = envOf): boolean {
  const env = ofProcess(pid, read)
  return env !== undefined && dir('closedState', env) === folder
}

export const oldWatchers = (folder: string, list: () => Proc[] = processes, saves = savesHere): number[] =>
  list()
    .filter(p => OLD.test(`${p.cmdline} `) && saves(p.pid, folder))
    .map(p => p.pid)
