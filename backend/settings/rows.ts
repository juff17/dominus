import { text } from '../core/text.ts'
import type { PromptFile } from './prompts.ts'
import type { SettingRow } from './catalog.ts'

export type Choice<V extends string = string> = { value: V; label: string }

export const RowType = { Choice: 'choice', Number: 'number', Bool: 'bool', Flags: 'flags', Order: 'order', File: 'file', Hosts: 'hosts', List: 'list', Text: 'text', Skill: 'skill', Data: 'data' } as const
export type RowType = (typeof RowType)[keyof typeof RowType]

type Row<K extends string, T extends string, V> = { key: K; label: string; sub: string; note?: string; type: T; default: V }
const Look = { Radio: 'radio', Menu: 'menu' } as const
type Look = (typeof Look)[keyof typeof Look]
export type ChoiceRow<K extends string = string, V extends string = string> = Row<K, typeof RowType.Choice, V> & { choices: Choice<V>[]; look: Look }
export type NumberRow<K extends string = string> = Row<K, typeof RowType.Number, number> & { min: number; max: number; step: number; unit: string; look?: Look; none?: true; when?: string }
export type BoolRow<K extends string = string> = Row<K, typeof RowType.Bool, boolean>
export type FlagsRow<K extends string = string> = Row<K, typeof RowType.Flags, string[]> & { choices: Choice[] }
export type OrderRow<K extends string = string> = Row<K, typeof RowType.Order, string[]> & { choices: Choice[] }
export type FileRow<K extends string = string> = Row<K, typeof RowType.File, string> & { dir: boolean; exec: boolean; empty: string }
export type HostsRow<K extends string = string> = Row<K, typeof RowType.Hosts, string[]> & { cli: 'gh' | 'glab'; when: string }
export type ListRow<K extends string = string> = Row<K, typeof RowType.List, string[]> & { item: RegExp; max: number; keep: string[]; empty: string; when?: string }
export type TextRow<K extends string = string> = Row<K, typeof RowType.Text, string> & { item: RegExp; max: number; empty: string; hidden?: true }
export type SkillRow<K extends string = string> = Row<K, typeof RowType.Skill, string> & { look: 'menu'; warn: string }
export type DataRow<K extends string = string, V = unknown> = { key: K; label: string; sub: string; type: typeof RowType.Data; default: V; check: (v: unknown) => v is V; read: (v: unknown) => V }
export type Setting = ChoiceRow | NumberRow | BoolRow | FlagsRow | OrderRow | FileRow | HostsRow | ListRow | TextRow | SkillRow
export type SettingValue = Setting['default']

export type Heading = { head: string; sub?: string }
export type PromptLine = { prompt: PromptFile; when?: string }
export const LoginId = { Jira: 'jira', Gh: 'gh', Glab: 'glab' } as const
export type LoginId = (typeof LoginId)[keyof typeof LoginId]
export type LoginLine = { login: LoginId; label: string; sub: string; when?: string }
export const PickerId = { Board: 'board', Environments: 'environments', SpeechModel: 'speechModel' } as const
export type PickerId = (typeof PickerId)[keyof typeof PickerId]
export type PickerLine = { picker: PickerId; label: string; sub: string }
export type SectionRow = SettingRow | Heading | PromptLine | LoginLine | PickerLine
export const SectionGroup = { App: 'app', Integrations: 'integrations', Agents: 'agents', Monitors: 'monitors' } as const
export type SectionGroup = (typeof SectionGroup)[keyof typeof SectionGroup]
export type Section = { id: string; group: string; name: string; where: string; rows: SectionRow[] }

export const isSetting = <R extends object>(r: R): r is Extract<R, { key: string }> => 'key' in r

type Named = { label?: string; sub?: string; note?: string }
type RowWords = Named & { unit?: string; empty?: string; choices?: Record<string, string> }
export type SectionWords = {
  name?: string
  where?: string
  heads?: Record<string, string | { name: string; sub?: string }>
  login?: Record<string, Named>
  pickers?: Record<string, Named>
}
type SettingsText = { groups?: Record<string, string>; rows?: Record<string, RowWords>; sections?: Record<string, SectionWords>; skills?: { dominus?: string; missing?: string; warn?: string } }
export const T = text<SettingsText>('settings')
export const words = (key: string): RowWords => T.rows?.[key] ?? {}
const named = (key: string) => ({ label: words(key).label ?? key, sub: words(key).sub ?? '', ...(words(key).note ? { note: words(key).note } : {}) })

type Choosable<V extends string> = V | readonly [value: V, label: string]
const opts = <V extends string>(key: string, list: readonly Choosable<V>[]): Choice<V>[] =>
  list.map(c => (typeof c === 'string' ? { value: c, label: words(key).choices?.[c] ?? c } : { value: c[0], label: c[1] }))

const MENU_FROM = 5
const PICK_MOST = 9
const MENU_KEY = /\.(coder|model|mode|effort)$/
export const choice = <K extends string, const V extends string>(key: K, choices: readonly Choosable<V>[], def: NoInfer<V>): ChoiceRow<K, V> => ({
  key,
  ...named(key),
  type: 'choice',
  choices: opts(key, choices),
  look: choices.length >= MENU_FROM || MENU_KEY.test(key) ? Look.Menu : Look.Radio,
  default: def,
})
// none: 0 stands for no limit, shown as an empty box.
type Range = { min: number; max: number; step?: number; when?: string; none?: boolean }
export const number = <K extends string>(key: K, def: number, { min, max, step = 1, when, none = false }: Range): NumberRow<K> => {
  const values = Math.floor((max - min) / step) + 1
  const look = values > PICK_MOST ? null : values >= MENU_FROM ? 'menu' : 'radio'
  return { key, ...named(key), type: 'number', min, max, step, unit: words(key).unit ?? '', ...(look ? { look } : {}), ...(none ? { none: true as const } : {}), ...(when ? { when } : {}), default: def }
}
export const bool = <K extends string>(key: K, def: boolean): BoolRow<K> => ({ key, ...named(key), type: 'bool', default: def })
export const flags = <K extends string>(key: K, choices: readonly string[], def: string[]): FlagsRow<K> => ({ key, ...named(key), type: 'flags', choices: opts(key, choices), default: def })
export const order = <K extends string>(key: K, choices: readonly string[]): OrderRow<K> => ({ key, ...named(key), type: 'order', choices: opts(key, choices), default: [...choices] })
type FileOptions = { dir?: boolean; exec?: boolean }
export const file = <K extends string>(key: K, { dir = false, exec = false }: FileOptions = {}): FileRow<K> => ({ key, ...named(key), type: 'file', dir, exec, empty: words(key).empty ?? '', default: '' })
export const hosts = <K extends string>(key: K, cli: HostsRow['cli'], def: string[], when: string): HostsRow<K> => ({ key, ...named(key), type: 'hosts', cli, when, default: def })
type ListOptions = { item: RegExp; max?: number; keep?: string[]; when?: string }
export const list = <K extends string>(key: K, def: string[], { item, max = 12, keep = [], when }: ListOptions): ListRow<K> => ({
  key,
  ...named(key),
  type: 'list',
  item,
  max,
  keep,
  empty: words(key).empty ?? '',
  ...(when ? { when } : {}),
  default: def,
})
type TextOptions = { item?: RegExp; max?: number; def?: string; hidden?: boolean }
export const textRow = <K extends string>(key: K, { item = /^.+$/, max = 200, def = '', hidden = false }: TextOptions = {}): TextRow<K> => ({
  key,
  ...named(key),
  type: 'text',
  item,
  max,
  empty: words(key).empty ?? '',
  ...(hidden ? { hidden: true as const } : {}),
  default: def,
})
const fill = (text: string, vars: Record<string, string>): string => text.replace(/\{(\w+)\}/g, (all, k: string) => vars[k] ?? all)
const skillName = (id: string): string => id.split(':').pop() ?? id
export const skill = <K extends string>(key: K, def: string): SkillRow<K> => ({ key, ...named(key), type: 'skill', look: 'menu', warn: fill(T.skills?.warn ?? '', { name: skillName(def) }), default: def })
export function skillChoices(r: SkillRow, value: string, installed: readonly { id: string }[]): Choice[] {
  const name = skillName(r.default)
  const others = installed.filter(s => s.id !== r.default).map(s => ({ value: s.id, label: s.id }))
  const known = value === r.default || others.some(c => c.value === value)
  const missing = known ? [] : [{ value, label: fill(T.skills?.missing ?? '{id} (not installed)', { id: value }) }]
  return [{ value: r.default, label: fill(T.skills?.dominus ?? '{name} (Dominus)', { name }) }, ...others, ...missing]
}
export const data = <K extends string, V>(key: K, def: V, check: (v: unknown) => v is V, read: (v: unknown) => V): DataRow<K, V> => ({ key, label: key, sub: '', type: 'data', default: def, check, read })

type LoginDef = { loginId: LoginId; when?: string }
type PickerDef = { pickerId: PickerId }
type Def = Setting | Heading | PromptLine | LoginDef | PickerDef
export const head = (id: string): Heading => ({ head: id })
export const prompt = (id: PromptFile, when?: string): PromptLine => ({ prompt: id, ...(when ? { when } : {}) })
export const login = (id: LoginId, when?: string): LoginDef => ({ loginId: id, ...(when ? { when } : {}) })
export const picker = (id: PickerId): PickerDef => ({ pickerId: id })
export const define = <D extends Def>(id: string, group: SectionGroup, rows: D[]) => ({ id, group, rows })
