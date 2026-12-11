import { text } from '../core/text.ts'
import type { PromptFile } from './prompts.ts'
import type { SettingRow } from './catalog.ts'

export type Choice<V extends string = string> = { value: V; label: string }

type Row<K extends string, T extends string, V> = { key: K; label: string; sub: string; type: T; default: V }
export type ChoiceRow<K extends string = string, V extends string = string> = Row<K, 'choice', V> & { choices: Choice<V>[] }
export type NumberRow<K extends string = string> = Row<K, 'number', number> & { min: number; max: number; step: number; unit: string; when?: string }
export type BoolRow<K extends string = string> = Row<K, 'bool', boolean>
export type FlagsRow<K extends string = string> = Row<K, 'flags', string[]> & { choices: Choice[] }
export type FileRow<K extends string = string> = Row<K, 'file', string> & { dir: boolean; exec: boolean; empty: string }
export type HostsRow<K extends string = string> = Row<K, 'hosts', string[]> & { cli: 'gh' | 'glab'; when: string }
export type ListRow<K extends string = string> = Row<K, 'list', string[]> & { item: RegExp; max: number; keep: string[]; empty: string }
export type TextRow<K extends string = string> = Row<K, 'text', string> & { item: RegExp; max: number; empty: string }
export type RuleAction = Choice & { sub: string }
export type Rule = { match: { authors: string[] }; action: string }
export type RulesRow<K extends string = string> = Row<K, 'rules', Rule[]> & { actions: RuleAction[]; author: RegExp; max: number; maxAuthors: number }
export type Setting = ChoiceRow | NumberRow | BoolRow | FlagsRow | FileRow | HostsRow | ListRow | TextRow | RulesRow
export type SettingValue = Setting['default']

export type Heading = { head: string }
export type PromptLine = { prompt: PromptFile }
export type FixedLine = { fixed: string; label: string; sub: string }
export type LoginLine = { login: 'jira'; label: string; sub: string }
export type SectionRow = SettingRow | Heading | PromptLine | FixedLine | LoginLine
export type SectionGroup = 'app' | 'agents' | 'monitors'
export type Section = { id: string; group: string; name: string; where: string; rows: SectionRow[] }

export const isSetting = <R extends object>(r: R): r is Extract<R, { key: string }> => 'key' in r

type Named = { label?: string; sub?: string }
type RowWords = Named & { unit?: string; empty?: string; choices?: Record<string, string>; hints?: Record<string, string> }
export type SectionWords = {
  name?: string
  where?: string
  heads?: Record<string, string>
  fixed?: Record<string, Named & { value?: string }>
  aliases?: Record<string, Named>
  login?: Record<string, Named>
}
type SettingsText = { groups?: Record<string, string>; rows?: Record<string, RowWords>; sections?: Record<string, SectionWords> }
export const T = text<SettingsText>('settings')
export const words = (key: string): RowWords => T.rows?.[key] ?? {}
const named = (key: string) => ({ label: words(key).label ?? key, sub: words(key).sub ?? '' })

type Choosable<V extends string> = V | readonly [value: V, label: string]
const opts = <V extends string>(key: string, list: readonly Choosable<V>[]): Choice<V>[] =>
  list.map(c => (typeof c === 'string' ? { value: c, label: words(key).choices?.[c] ?? c } : { value: c[0], label: c[1] }))

export const choice = <K extends string, const V extends string>(key: K, choices: readonly Choosable<V>[], def: NoInfer<V>): ChoiceRow<K, V> => ({ key, ...named(key), type: 'choice', choices: opts(key, choices), default: def })
type Range = { min: number; max: number; step?: number; when?: string }
export const number = <K extends string>(key: K, def: number, { min, max, step = 1, when }: Range): NumberRow<K> => ({ key, ...named(key), type: 'number', min, max, step, unit: words(key).unit ?? '', ...(when ? { when } : {}), default: def })
export const bool = <K extends string>(key: K, def: boolean): BoolRow<K> => ({ key, ...named(key), type: 'bool', default: def })
export const flags = <K extends string>(key: K, choices: readonly string[], def: string[]): FlagsRow<K> => ({ key, ...named(key), type: 'flags', choices: opts(key, choices), default: def })
type FileOptions = { dir?: boolean; exec?: boolean }
export const file = <K extends string>(key: K, { dir = false, exec = false }: FileOptions = {}): FileRow<K> => ({ key, ...named(key), type: 'file', dir, exec, empty: words(key).empty ?? '', default: '' })
export const hosts = <K extends string>(key: K, cli: HostsRow['cli'], def: string[], when: string): HostsRow<K> => ({ key, ...named(key), type: 'hosts', cli, when, default: def })
type ListOptions = { item: RegExp; max?: number; keep?: string[] }
export const list = <K extends string>(key: K, def: string[], { item, max = 12, keep = [] }: ListOptions): ListRow<K> => ({ key, ...named(key), type: 'list', item, max, keep, empty: words(key).empty ?? '', default: def })
type TextOptions = { item?: RegExp; max?: number; def?: string }
export const textRow = <K extends string>(key: K, { item = /^.+$/, max = 200, def = '' }: TextOptions = {}): TextRow<K> => ({ key, ...named(key), type: 'text', item, max, empty: words(key).empty ?? '', default: def })
type RulesOptions = { author: RegExp; max?: number; maxAuthors?: number }
export const rules = <K extends string>(key: K, actions: readonly string[], { author, max = 30, maxAuthors = 20 }: RulesOptions): RulesRow<K> => ({
  key,
  ...named(key),
  type: 'rules',
  actions: opts(key, actions).map(a => ({ ...a, sub: words(key).hints?.[a.value] ?? '' })),
  author,
  max,
  maxAuthors,
  default: [],
})

type FixedDef = { fixedId: string }
type AliasDef = { alias: string }
type LoginDef = { loginId: 'jira' }
type Def = Setting | Heading | PromptLine | FixedDef | AliasDef | LoginDef
export const head = (id: string): Heading => ({ head: id })
export const prompt = (id: PromptFile): PromptLine => ({ prompt: id })
export const fixed = (id: string): FixedDef => ({ fixedId: id })
export const alias = (key: string): AliasDef => ({ alias: key })
export const login = (id: 'jira'): LoginDef => ({ loginId: id })
export const define = <D extends Def>(id: string, group: SectionGroup, rows: D[]) => ({ id, group, rows })
