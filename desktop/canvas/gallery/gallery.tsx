import { render } from 'preact'
import 'preact/compat'
import '../../src/renderer/api.ts'
import '../../src/renderer/screens/approvals-screen.tsx'
import { foundations } from './foundations.tsx'
import { controls } from './controls.tsx'
import { labels } from './labels.tsx'
import { rows } from './rows.tsx'
import { overlays } from './overlays.tsx'
import { Sheet } from './parts.tsx'
const all = { ...foundations, ...controls, ...labels, ...rows, ...overlays }
const s = all[location.hash.slice(1) as keyof typeof all]
render(<Sheet s={s} />, document.getElementById('app') as HTMLElement)
