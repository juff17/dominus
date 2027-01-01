import type { Api } from '../server/endpoint.ts'
import { AGENT_API } from '../services/agents/api.ts'
import { HISTORY_API } from '../services/agents/history-api.ts'
import { APPROVAL_API } from '../services/approvals/api.ts'
import { WATCHED_API } from '../services/approvals/watched-api.ts'
import { DIFF_API } from '../services/approvals/diffs/api.ts'
import { AUTOMATION_API } from '../services/automations/api.ts'
import { BROWSER_API } from '../services/browser/api.ts'
import { CHAT_API } from '../services/chat/api.ts'
import { LOG_API } from '../services/logs/api.ts'
import { WATCHER_API } from '../services/logs/watchers-api.ts'
import { MONITOR_API } from '../services/monitors/api.ts'
import { SETTINGS_API } from '../services/settings/api.ts'
import { TICKET_API } from '../services/tickets/api.ts'
import { SEARCH_API } from '../services/search/api.ts'
import { DATA_API } from '../services/data/api.ts'
import { DRAFT_API } from '../services/tickets/drafts-api.ts'
import { WORKSPACE_API } from '../services/workspace/api.ts'
import { DIAGRAM_API } from '../services/workspace/diagrams/api.ts'
import { DICTATION_API } from '../services/workspace/dictation/api.ts'
import { HUB_API } from '../services/workspace/hub/api.ts'
import { TODO_API } from '../services/workspace/todos/api.ts'
import { OWN_API } from './api.ts'
import { OLD_API } from './old/api.ts'

export const APIS: readonly Api[] = [
  OWN_API,
  DATA_API,
  AGENT_API,
  CHAT_API,
  SEARCH_API,
  BROWSER_API,
  HISTORY_API,
  APPROVAL_API,
  DIFF_API,
  WATCHED_API,
  MONITOR_API,
  TICKET_API,
  DRAFT_API,
  LOG_API,
  WATCHER_API,
  TODO_API,
  WORKSPACE_API,
  HUB_API,
  DICTATION_API,
  DIAGRAM_API,
  SETTINGS_API,
  AUTOMATION_API,
  OLD_API,
]
