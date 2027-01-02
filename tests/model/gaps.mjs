export const SENDS_AFTER_A_RESTART = {
  file: '/services/approvals/engine.ts',
  from: "if (cut) finish(cut.p, 'failed', false, CUT_OFF, cut.by, { isCutOff: true })",
  to: 'if (cut) { delete cut.p.running; w.store.save(cut.p); void approve(cut.p.id) }',
}

export const APPROVES_WITHOUT_LEAVE = {
  file: '/services/approvals/engine.ts',
  from: 'if (policy !== Policy.Agent && policy !== Policy.Auto) return false',
  to: '',
}

export const LOSES_WHAT_WAITS = {
  file: '/services/approvals/engine.ts',
  from: 'if (isLongSettled(p, at) && !isRunning(p)) putAway(p)',
  to: 'if (!isRunning(p)) putAway(p)',
}
