export const rearm = (names: readonly string[]): string =>
  [
    `The computer restarted, which stopped this session's Monitor${names.length === 1 ? '' : 's'}: ${names.join('; ')}.`,
    'Arm it again now with the same command. A Dominus watcher remembers what it already told you and carries on from there.',
    "The restart also cleared the proposals that were waiting in Approvals. If you had any, check list_my_proposals and propose again what's missing and still applies.",
    "Don't start other work.",
  ].join(' ')
