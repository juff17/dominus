// What the Alt+M popup starts with from your settings: the PRs filter, the
// attach options' defaults, the Logs form's choices.

import type { Settings } from '../../settings/catalog.ts'
import { MODEL_IDS } from '../../settings/models.ts'
import { load as settings } from '../../settings/settings.ts'
import { attachDefaults, effortChoices, logsDefaults } from '../../services/monitors/options.ts'
import { keepMsOf } from '../../services/monitors/pipelines.ts'
import type { StartOptions } from './state.ts'


export function startOptions(v: Settings = settings()): StartOptions {
  return {
    fromPrs: v['monitors.pipelines.fromPrs'],
    keepMs: keepMsOf(v['monitors.pipelines.keepFinished']),
    logs: logsDefaults(v),
    role: v['monitors.startOn'],
    edit: () => {
      const now = settings()
      return { editor: now['approvals.editor'], edited: now['approvals.edited'] }
    },
    endedFor: v['hub.endedFor'],
    drafts: v['monitors.drafts'],
    options: { models: MODEL_IDS, efforts: effortChoices(), ...attachDefaults(v), askStop: v['hub.askStopMonitor'] },
  }
}
