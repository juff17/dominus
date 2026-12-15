type Warning = { kind: 'skew'; app: string; daemon: string } | { kind: 'plugin'; app: string; plugin: string }
export type Notice = { kind: 'update'; version: string } | Warning
type Update = { version: string; isInstalling: boolean }
export type Notices = { update: Update | null; warning: Warning | null }

type NoticeBoard = {
  now: () => Notices
  show: (n: Notice) => void
  dismissUpdate: () => void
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
    dismissUpdate: () => {
      if (!now.update || now.update.isInstalling) return
      dismissed = now.update.version
      set({ update: null })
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
