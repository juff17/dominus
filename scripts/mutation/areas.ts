export type Area = { name: string; code: RegExp; tests: RegExp }

export const AREAS: readonly Area[] = [
  { name: 'guard', code: /^plugins\/dominus\/lib\/ts\/(?!.*\.test\.ts$).*\.ts$/, tests: /^plugins\/dominus\/(lib\/ts|tests)\/.*\.test\.ts$/ },
  { name: 'proposals', code: /^backend\/services\/approvals\/(?!(?:.*\.test|.*routes|history|module|public)\.ts$)[^/]+\.ts$/, tests: /^backend\/services\/approvals\/[^/]+\.test\.ts$/ },
  { name: 'redaction', code: /^backend\/core\/redact\.ts$/, tests: /^backend\/core\/redact(\.property)?\.test\.ts$/ },
]
