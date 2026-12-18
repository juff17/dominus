import { useEffect, useState } from 'preact/hooks'
import { D } from '../api.ts'

const MINIMIZE = 'M1 5.5h8'
const MAXIMIZE = 'M1.5 1.5h7v7h-7z'
const RESTORE = 'M1.5 3.5h5v5h-5zM3.5 3.5v-2h5v5h-2'
const CLOSE = 'M1.5 1.5l7 7M8.5 1.5l-7 7'

function WinButton({ label, d, onClick, isClose = false }: { label: string; d: string; onClick: () => void; isClose?: boolean }) {
  return (
    <button type="button" class={`win-btn${isClose ? ' close' : ''}`} aria-label={label} title={label} onClick={onClick}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" style={{ fill: 'none', stroke: 'currentColor', strokeWidth: 1 }}>
        <path d={d} />
      </svg>
    </button>
  )
}

export function WinButtons() {
  const [isMaximized, setMaximized] = useState(false)
  useEffect(() => {
    void D().win.isMaximized().then(setMaximized)
    return D().win.onMaximized(setMaximized)
  }, [])
  return (
    <>
      <WinButton label="Minimize" d={MINIMIZE} onClick={() => D().win.minimize()} />
      <WinButton label={isMaximized ? 'Restore' : 'Maximize'} d={isMaximized ? RESTORE : MAXIMIZE} onClick={() => D().win.maximize()} />
      <WinButton label="Close" d={CLOSE} onClick={() => D().win.close()} isClose />
    </>
  )
}
