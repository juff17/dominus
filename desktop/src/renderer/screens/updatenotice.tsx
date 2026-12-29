import { Tone } from '../states.ts'
import { D, Dialog, openDialog, say } from '../api.ts'
import { CloseButton } from '../parts.tsx'
import { ICON, Icon } from '../icons.tsx'
import { Button } from '../button.tsx'

export async function install(): Promise<void> {
  const exit = await D().app.update()
  if (exit !== 0) say({ isOk: false, message: 'Couldn’t update Dominus. Try again, or run dominus update in a terminal to see why.' })
}

function dismiss(): void {
  D().app.dismissUpdate()
  say({ isOk: true, message: 'Hidden until you next open Dominus' })
}

export function UpdateNotice({ version, isInstalling }: { version: string; isInstalling: boolean }) {
  return (
    <div class="update-notice" role="status" data-testid="update">
      <Icon d={ICON.update} tone={Tone.Accent} width={2} />
      <div class="grow">
        <strong>Dominus {version} is out</strong>
        <div class="update-text">
          {isInstalling ? 'Downloading and checking it. The app restarts when it’s ready; your agents keep running.' : 'Updating restarts the app; your agents keep running.'}
        </div>
        <div class="update-btns">
          <Button onClick={() => openDialog(Dialog.ReleaseNotes)}>
            What’s new
          </Button>
          <Button kind="main" disabled={isInstalling} onClick={() => void install()}>
            {isInstalling ? 'Updating…' : 'Update'}
          </Button>
        </div>
      </div>
      {!isInstalling && <CloseButton label="Dismiss" title="Hide until you next open Dominus" onClick={dismiss} />}
    </div>
  )
}
