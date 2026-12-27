import { type RunResult, runSync } from './proc.ts'

export const NO_FSMONITOR = ['-c', 'core.fsmonitor=']
export const SAFE_GIT = [...NO_FSMONITOR, '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.ext.allow=never']

const GIT_MS = 30_000
export const gitSync = (args: string[]): RunResult => runSync(['git', ...SAFE_GIT, ...args], { timeout: GIT_MS })
