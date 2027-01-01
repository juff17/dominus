import { Tone } from '../states.ts'
import type { Skew } from '../../main/notices.ts'
import { D, Dialog, openDialog, say, useOnce } from '../api.ts'
import { mayRestart } from '../leavewindow.ts'
import { Banner, CloseButton } from '../parts.tsx'
import { ICON, Icon } from '../icons.tsx'
import { Button } from '../button.tsx'

export async function install(): Promise<void> {
  if (!(await mayRestart('Update'))) return
  const exit = await D().app.update()
  if (exit !== 0) say({ isOk: false, message: 'Couldn’t update Dominus. Try again, or run dominus update in a terminal to see why.' })
}

function dismiss(): void {
  D().app.dismissUpdate()
  say({ isOk: true, message: 'Hidden until you next open Dominus' })
}

async function restart(): Promise<void> {
  if (!(await mayRestart('Restart'))) return
  const exit = await D().app.restart()
  if (exit !== 0) say({ isOk: false, message: 'Couldn’t restart Dominus. Run dominus restart in a terminal to see why.' })
}

function skewText({ why, app, daemon }: Skew): string {
  if (why === 'newCode') return 'The code has changed since Dominus started. Restart Dominus to run it.'
  if (why === 'newer') return `Dominus ${daemon} is installed, and this window still runs ${app}. Restart Dominus to finish the update.`
  if (why === 'down') return 'dominusd doesn’t start or doesn’t answer. Restart Dominus to try again. If that doesn’t help, run dominus restart in a terminal to see why.'
  if (why === 'refused') return daemon
  if (why === 'finishing') return 'Dominus is finishing its work before it restarts. What you see may be out of date until then.'
  if (why === 'oldBuild') return 'The app couldn’t be built from the new code, so this window runs the old one. Run dominus restart in a terminal to see why.'
  return `This window runs Dominus ${app}, but dominusd runs ${daemon}. Restart Dominus so both run the same version.`
}

export function SkewNotice(skew: Skew) {
  const [isRestarting, once] = useOnce()
  const isQuiet = skew.why === 'newer' || skew.why === 'newCode' || skew.why === 'finishing'
  return (
    <Banner tone={isQuiet ? undefined : Tone.Warn} isFlat role={isQuiet ? 'status' : 'alert'} testId="skew">
      <span class="banner-row">
        <span class="grow">{skewText(skew)}</span>
        {skew.why !== 'refused' && skew.why !== 'finishing' && (
          <Button disabled={isRestarting} onClick={() => void once(restart)}>
            {isRestarting ? 'Restarting…' : 'Restart Dominus'}
          </Button>
        )}
      </span>
    </Banner>
  )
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
