// Settings changed through dominusd's API, for every screen that changes one:
// dominusd checks each value against its row, and hands a changed keybind to
// tmux and Ghostty. Reading them stays a read of the file (settings.ts).

import type { SettingKey } from '../settings/catalog.ts'
import { type Caller, request } from './remote.ts'
import type { Result } from './result.ts'

// `warning` says a keybind was saved but tmux or Ghostty didn't take it up.
export type SettingsAnswer = { warning?: string | null }

// Every key is checked before any is saved.
export const changeSettings = (c: Caller, changes: Partial<Record<SettingKey, unknown>>): Promise<Result<SettingsAnswer>> =>
  request<SettingsAnswer>(c, 'PATCH', '/v1/settings', changes)

// Back to the row's default.
export const resetSetting = (c: Caller, key: SettingKey): Promise<Result<SettingsAnswer>> =>
  request<SettingsAnswer>(c, 'DELETE', `/v1/settings/${encodeURIComponent(key)}`)
