export const prLabel = (ref: string): string => ref.replace(/^([#!])(\d+)$/, (_m, sign: string, n: string) => `${sign === '!' ? 'MR' : 'PR'}!${n}`)
