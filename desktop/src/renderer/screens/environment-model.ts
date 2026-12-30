type Variable = { name: string; isSecret: boolean; value?: string }
export type Environment = { id: string; name: string; instructions: string; variables: Variable[] }
const Store = { Keyring: 'keyring', File: 'file' } as const
type Store = (typeof Store)[keyof typeof Store]
export type Environments = { environments: Environment[]; store: Store; hasKeyring: boolean }

export type DraftVariable = { key: number; name: string; from: string; isSecret: boolean; isSaved: boolean; value: string | null }
export type Draft = { key: number; id: string | null; name: string; instructions: string; variables: DraftVariable[] }
export type Body = { name: string; instructions: string; variables: { name: string; isSecret: boolean; value?: string; from?: string }[] }

const SECRET_NAME = /PASS|TOKEN|SECRET|KEY|CREDENTIAL|PRIVATE/i

let keys = 0
export const blankVariable = (): DraftVariable => ({ key: ++keys, name: '', from: '', isSecret: false, isSaved: false, value: '' })

export const draftOf = (e: Environment | null): Draft =>
  e
    ? { key: ++keys, id: e.id, name: e.name, instructions: e.instructions, variables: e.variables.map(v => ({ key: ++keys, name: v.name, from: v.name, isSecret: v.isSecret, isSaved: v.isSecret, value: v.isSecret ? null : (v.value ?? '') })) }
    : { key: ++keys, id: null, name: '', instructions: '', variables: [blankVariable()] }

export function renamed(v: DraftVariable, name: string): DraftVariable {
  const looksSecret = !v.from && SECRET_NAME.test(name) && !SECRET_NAME.test(v.name)
  return { ...v, name, isSecret: looksSecret || v.isSecret }
}

export function flipped(v: DraftVariable): DraftVariable {
  if (v.isSecret) return { ...v, isSecret: false, value: v.value ?? '' }
  return { ...v, isSecret: true, value: v.isSaved && !v.value ? null : v.value }
}

const isBlank = (v: DraftVariable): boolean => !v.name.trim() && !v.value && !v.isSaved

export const bodyOf = (d: Draft): Body => ({
  name: d.name.trim(),
  instructions: d.instructions.trim(),
  variables: d.variables
    .filter(v => !isBlank(v))
    .map(v => {
      const name = v.name.trim()
      return { name, isSecret: v.isSecret, ...(v.value === null || (v.isSaved && !v.isSecret && !v.value) ? {} : { value: v.value }), ...(v.from && v.from !== name ? { from: v.from } : {}) }
    }),
})

export function afterSave(now: Draft | null, sent: Draft, saved: Environment): Draft | null {
  if (now === sent) return draftOf(saved)
  if (!now || now.key !== sent.key) return now
  const variables = now.variables.map(v => {
    const was = sent.variables.find(x => x.key === v.key)
    return was?.name.trim() ? { ...v, from: was.name.trim(), isSaved: was.isSecret } : v
  })
  return { ...now, id: saved.id, variables }
}

export type Quick = { name: string; url: string; username: string; password: string }

const withScheme = (url: string): string => (!url || /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `${/^(localhost|127\.|\[::1\])/i.test(url) ? 'http' : 'https'}://${url}`)

export function quickBody(q: Quick): Body {
  const variables = [
    { name: 'URL', isSecret: false, value: withScheme(q.url.trim()) },
    { name: 'USERNAME', isSecret: false, value: q.username.trim() },
    { name: 'PASSWORD', isSecret: true, value: q.password },
  ]
  return { name: q.name.trim(), instructions: '', variables: variables.filter(v => v.value) }
}

export const isChanged = (d: Draft, saved: Environment | null): boolean => JSON.stringify(bodyOf(d)) !== JSON.stringify(bodyOf(draftOf(saved)))

export const matching = <T extends { name: string }>(list: readonly T[], q: string, more: (x: T) => string = () => ''): T[] => {
  const words = q.trim().toLowerCase()
  return list.filter(x => `${x.name} ${more(x)}`.toLowerCase().includes(words))
}

export const addressOf = (e: Environment): string => {
  const url = e.variables.find(v => !v.isSecret && /^https?:\/\//.test(v.value ?? ''))?.value ?? ''
  return url.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

export const secretsOf = (e: Environment): string => {
  const n = e.variables.filter(v => v.isSecret).length
  return n === 1 ? '1 secret' : `${n} secrets`
}

export const keptIn = (d: Pick<Environments, 'store' | 'hasKeyring'>): string => {
  if (d.store === Store.Keyring) return 'Agents use a secret by its name, and its value stays in your system keyring.'
  if (d.hasKeyring) return 'Agents use a secret by its name. Some values are still in a private file on this computer. Save their environment again to move them to your system keyring.'
  return 'Agents use a secret by its name. Its value stays in a private file, as this computer has no system keyring. Run ./install.sh again to add one.'
}
