import { D, ask, followAgents } from './api.ts'
import { onlyOne } from './onlyone.ts'
import { followGuards, isGuarded, mayLeave } from './leaving.ts'
import { followUnsent, lossesNow, withoutText } from './unsent.ts'

const isUnsaved = (): boolean => isGuarded() || lossesNow().length > 0

async function mayEnd(verb?: string): Promise<boolean> {
  if (!(await mayLeave())) return false
  const losses = lossesNow()
  return !losses.length || ask(withoutText(losses, verb), verb ?? 'Leave', true)
}

export async function mayRestart(verb: 'Restart' | 'Update'): Promise<boolean> {
  if (!(await mayEnd(verb))) return false
  return !(await D().win.hasUnsavedBeside()) || ask(`Another window has something you haven’t sent or saved. ${verb} anyway?`, verb, true)
}

export function closeWindow(first = () => {}): void {
  const close = () => {
    first()
    D().win.close()
  }
  if (!isUnsaved()) {
    close()
    return
  }
  void onlyOne('close window', async () => {
    if (await mayEnd()) close()
  })
}

export function startLeaving(): void {
  let told = false
  const tell = () => {
    if (isUnsaved() === told) return
    told = !told
    D().win.unsaved(told)
  }
  followGuards(tell)
  followUnsent(tell)
  followAgents(tell)
  D().win.onLeave(() => {
    D().win.unsaved(isUnsaved())
    closeWindow()
  })
}
