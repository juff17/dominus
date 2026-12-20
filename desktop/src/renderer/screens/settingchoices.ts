import { useApi } from '../api.ts'

type Choice = { value: string; label: string }
type ChoiceRow = { key?: string; value?: unknown; choices?: Choice[] }

export function useSettingRow(key: string): { row: ChoiceRow | undefined; data: unknown } {
  const { data } = useApi<{ sections: { rows: ChoiceRow[] }[] }>('/v1/settings')
  return { row: data?.sections.flatMap(x => x.rows).find(r => r.key === key), data }
}

export function useChoiceNames(key: string): Record<string, string> {
  return Object.fromEntries((useSettingRow(key).row?.choices ?? []).map(c => [c.value, c.label]))
}
