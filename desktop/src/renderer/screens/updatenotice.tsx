import { D, Dialog, openDialog, say } from '../api.ts'
import { ICON, Icon } from '../ui.tsx'

export async function install(): Promise<void> {
  const exit = await D().app.update()
  if (exit !== 0) say({ isOk: false, message: 'Couldn’t update Dominus. Try again, or run dominus update in a terminal to see why.' })
}

function dismiss(): void {
  D().app.dismissUpdate()
  say({ isOk: true, message: 'Hidden until you next open Dominus.' })
}

export function UpdateNotice({ version, isInstalling }: { version: string; isInstalling: boolean }) {
  return (
    <div class="update-notice" role="status" data-testid="update">
      <Icon d={ICON.update} color="var(--patina)" width={2} />
      <div class="grow">
        <strong>Dominus {version} is out</strong>
        <div class="update-text">
          {isInstalling ? 'Downloading and checking it. The app restarts when it’s ready; your agents keep running.' : 'Updating restarts the app; your agents keep running.'}
        </div>
        <div class="update-btns">
          <button type="button" class="b b-fill" disabled={isInstalling} onClick={() => void install()}>
            {isInstalling ? 'Updating…' : 'Update'}
          </button>
          <button type="button" class="b b-line" onClick={() => openDialog(Dialog.ReleaseNotes)}>
            Details
          </button>
        </div>
      </div>
      {!isInstalling && (
        <button type="button" class="icon-btn" aria-label="Dismiss" title="Hide until you next open Dominus" onClick={dismiss}>
          <Icon d={ICON.close} size={14} width={2.2} />
        </button>
      )}
    </div>
  )
}
