import { type Got, useGot } from '../endpoints.ts'

type SettingsRow = Got<'GET /v1/settings'>['sections'][number]['rows'][number]

export function useSettingRow(key: string): { row: SettingsRow | undefined; data: unknown } {
  const { data } = useGot('GET /v1/settings')
  return { row: data?.sections.flatMap(x => x.rows).find(r => r.key === key), data }
}

export function useChoiceNames(key: string): Record<string, string> {
  return Object.fromEntries((useSettingRow(key).row?.choices ?? []).map(c => [c.value, c.label]))
}
