export const SENDS_AFTER_A_RESTART = {
  file: '/services/approvals/engine.ts',
  from: "if (cut) finish(cut.p, 'failed', false, CUT_OFF, cut.by, { isCutOff: true })",
  to: 'if (cut) { delete cut.p.running; w.store.save(cut.p); void approve(cut.p.id) }',
}
