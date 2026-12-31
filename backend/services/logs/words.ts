export const LIMIT_MOST = 5000
export const QUERY_MOST = 500
export const PICKED_MOST = 2000
export const ANSWER_MOST = 600
export const COMMENT_MOST = 4000

export const WATCHER_LIMITS = { prompt: 4000, name: 40, quietAbout: 160, doing: 80, reads: 12, rules: 10 } as const
export const RULE_LIMITS = { query: 300, minMins: 5, maxMins: 1440, fields: 3, field: 80 } as const

export const ReportKind = { NeedsYou: 'needs_you', WorthKnowing: 'worth_knowing', AllFine: 'all_fine' } as const
export type ReportKind = (typeof ReportKind)[keyof typeof ReportKind]
export const ReportState = { Open: 'open', Done: 'done', Replaced: 'replaced' } as const
export type ReportState = (typeof ReportState)[keyof typeof ReportState]
export const REPORT_LIMITS = { title: 80, why: 400, next: 160, news: 200, lines: 10, services: 10, service: 200, updates: 20 } as const
