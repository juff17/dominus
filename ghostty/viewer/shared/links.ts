// Opening a link in the desktop's browser from a viewer: the same log lines
// from Monitors, the approvals panel and Tickets, and a note either way.

import type { Fields, Logger } from '../../core/log.ts'
import { type DetachedSpawn, openUrl } from '../../core/proc.ts'

export type LinkOpen = {
  spawn: DetachedSpawn
  log: Pick<Logger, 'info' | 'warn'>
  // Shown at once, since xdg-open says nothing when it works.
  opened: () => void
  // Shown when xdg-open couldn't be started; the caller redraws.
  failed: (err: Error) => void
}

// `fields` names what the link is for (a proposal's or a ticket's id).
export function openLink(o: LinkOpen, url: string, fields: Fields = {}): void {
  openUrl(o.spawn, url, err => {
    o.log.warn('link not opened', { ...fields, url, err: err.message })
    o.failed(err)
  })
  o.log.info('link opened', { ...fields, url })
  o.opened()
}
