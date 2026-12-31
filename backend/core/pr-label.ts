
export const isGitLab = (forge: string | undefined): boolean => forge === 'gl' || forge === 'gitlab'

export const RefWord = { Pr: 'PR', Mr: 'MR' } as const
export type RefWord = (typeof RefWord)[keyof typeof RefWord]
export const prWord = (forge: string | undefined): RefWord => (isGitLab(forge) ? RefWord.Mr : RefWord.Pr)

export const sameUrl = (url: string): string => url.trim().replace(/\/+$/, '').replace(/^http:/i, 'https:').toLowerCase()

export const prRef = (forge: string | undefined, n: number | string): string => `${isGitLab(forge) ? '!' : '#'}${n}`

export const refWord = (ref: string): RefWord => (ref.startsWith('!') ? RefWord.Mr : RefWord.Pr)

export const prLabel = (ref: string): string => ref.replace(/^([#!])(\d+)$/, (_m, sign: string, n: string) => `${refWord(sign)}!${n}`)

export const named = (ref: string, title: string): string => (ref && title ? `${ref}: ${title}` : ref || title)

export const isProject = (project: string): boolean => !/[?#%\s\p{Cc}]/u.test(project) && project.split('/').every(p => p !== '' && p !== '.' && p !== '..')

export const isNumbered = (project: string, n: string): boolean => isProject(project) && Number.isSafeInteger(Number(n))

export const LONGEST_LINK = 4000
