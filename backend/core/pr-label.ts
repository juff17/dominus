export const isGitLab = (forge: string | undefined): boolean => forge === 'gl' || forge === 'gitlab'

export const prWord = (forge: string | undefined): 'PR' | 'MR' => (isGitLab(forge) ? 'MR' : 'PR')

export const prRef = (forge: string | undefined, n: number | string): string => `${isGitLab(forge) ? '!' : '#'}${n}`

export const refWord = (ref: string): 'PR' | 'MR' => (ref.startsWith('!') ? 'MR' : 'PR')

export const prLabel = (ref: string): string => ref.replace(/^([#!])(\d+)$/, (_m, sign: string, n: string) => `${refWord(sign)}!${n}`)
