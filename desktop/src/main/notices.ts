const WarningKind = { Skew: 'skew', Plugin: 'plugin' } as const
type WarningKind = (typeof WarningKind)[keyof typeof WarningKind]
export const SkewWhy = { Differs: 'differs', Newer: 'newer', NewCode: 'newCode', Down: 'down', Refused: 'refused', OldBuild: 'oldBuild', Finishing: 'finishing' } as const
export type SkewWhy = (typeof SkewWhy)[keyof typeof SkewWhy]
export type Skew = { kind: typeof WarningKind.Skew; why: SkewWhy; app: string; daemon: string }
type Warning = Skew | { kind: typeof WarningKind.Plugin; app: string; plugin: string }
export type Notice = { kind: 'update'; version: string } | Warning
type Update = { version: string; isInstalling: boolean }
export type Notices = { update: Update | null; warning: Warning | null }

type NoticeBoard = {
  now: () => Notices
  show: (n: Notice) => void
  settle: (kind: WarningKind) => void
  dismissUpdate: () => void
  forgetDismissed: () => void
  install: (run: () => Promise<number | null>) => Promise<number | null>
}

export function noticeBoard(onChange: (n: Notices) => void): NoticeBoard {
  let now: Notices = { update: null, warning: null }
  let dismissed = ''
  const set = (next: Partial<Notices>) => {
    now = { ...now, ...next }
    onChange(now)
  }
  return {
    now: () => now,
    show: n => {
      if (n.kind !== 'update') return set({ warning: n })
      if (n.version === dismissed || now.update?.isInstalling) return
      set({ update: { version: n.version, isInstalling: false } })
    },
    settle: kind => {
      if (now.warning?.kind === kind) set({ warning: null })
    },
    dismissUpdate: () => {
      if (!now.update || now.update.isInstalling) return
      dismissed = now.update.version
      set({ update: null })
    },
    forgetDismissed: () => {
      dismissed = ''
    },
    install: async run => {
      const update = now.update
      if (!update || update.isInstalling) return 0
      set({ update: { ...update, isInstalling: true } })
      try {
        return await run()
      } finally {
        set({ update: { ...update, isInstalling: false } })
      }
    },
  }
}

function staysDown(board: NoticeBoard, isSteady: boolean): boolean {
  const { warning } = board.now()
  return !isSteady && warning?.kind === WarningKind.Skew && warning.why === SkewWhy.Down
}

export function showMet(board: NoticeBoard, notice: Notice, isSteady: boolean): void {
  if (!staysDown(board, isSteady)) board.show(notice)
}

type Well = { isSteady: boolean; oldBuild: Notice | null; checkPlugin: () => void }
export function allWell(board: NoticeBoard, { isSteady, oldBuild, checkPlugin }: Well): void {
  if (staysDown(board, isSteady)) return
  if (oldBuild) {
    board.show(oldBuild)
    return
  }
  board.settle(WarningKind.Skew)
  checkPlugin()
}
