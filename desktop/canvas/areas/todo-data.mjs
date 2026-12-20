import { ok, min, hour, day, HOME } from '../world.mjs'
import { readable } from './blob-data.mjs'
export const CATEGORIES = ['bug', 'feature', 'follow-up', 'docs', 'question', 'other']
export const TYPES = ['research', 'decide', 'action', 'review', 'chore']
export const ORIGIN = { cwd: null, worktree: null, pane: null, paneServer: null, session: null, agentId: null }
export const todo = o => {
  const repo = o.repo ?? 'api'
  return { category: 'follow-up', type: null, note: '', by: 'you', createdAt: hour(2), doneAt: null, root: `${HOME}/${repo}`, repo, branch: null, filing: null, filingError: null, filingStartedAt: null, handoff: null, images: [], origin: ORIGIN, ...o }
}
export const image = n => ({ n, path: `/home/dev/.cache/dominus/todo-images/paste-${n}.png` })
export const todos = () => [
  todo({ id: 'k3f', title: 'Look into the slow CSV export', category: 'bug', type: 'research', repo: 'web', note: 'Only on accounts with more than 50,000 rows. Amy saw it twice this week.', createdAt: hour(3), images: [image(1), image(2)] }),
  todo({ id: 'p9x', title: 'Refund emails show the wrong currency', category: 'bug', repo: 'billing', note: 'The template always prints dollars.', by: 'claude', createdAt: min(48), branch: 'ENG-398-invoice-rounding' }),
  todo({ id: 'm2a', title: 'Let admins export the audit log', category: 'feature', type: 'action', repo: 'api', note: 'CSV first. JSON can wait.', createdAt: day(1) }),
  todo({ id: 't7c', title: 'Rename the old env vars', category: 'follow-up', type: 'chore', repo: 'api', createdAt: hour(5), branch: 'ENG-412-retry-checkouts', by: 'claude' }),
  todo({ id: 'w4d', title: 'Delete the unused retry helper', category: 'follow-up', repo: 'web', createdAt: day(2) }),
  todo({ id: 'b8n', title: 'Write the release notes for 4.2', category: 'docs', type: 'action', repo: 'docs', createdAt: day(1), images: [image(1)] }),
  todo({ id: 'q1z', title: 'Do we still need the staging proxy?', category: 'question', type: 'decide', repo: 'infra', note: 'Ask Sam before the freeze ends.', createdAt: day(3) }),
  todo({ id: 'd5e', title: 'Pin the Node version in CI', category: 'follow-up', repo: 'infra', createdAt: hour(26), doneAt: hour(2) }),
  todo({ id: 'd6f', title: 'Set the session cookie path', category: 'bug', repo: 'api', createdAt: hour(30), doneAt: hour(4) }),
  todo({ id: 'd7g', title: 'Reply to Amy about the invoice totals', category: 'follow-up', repo: 'billing', createdAt: day(2), doneAt: hour(6) }),
]
export const filing = (o = {}) => todo({ id: 'f1a', title: 'The invoice PDF cuts off long customer names, fix it in billing', by: 'claude', repo: 'api', createdAt: min(2), filing: 'filing', filingStartedAt: min(2), ...o })
export const filingFailed = (o = {}) => todo({ id: 'f2b', title: 'Check why the nightly docs build takes 20 minutes', by: 'claude', repo: 'api', createdAt: min(9), filing: 'failed', filingError: 'Claude took longer than 3 minutes', filingStartedAt: min(9), ...o })
export const listed = (w, list) => {
  w.list = list
  w.replies['GET /v1/todos'] = () => ok({ todos: w.list, categories: CATEGORIES, types: TYPES })
}
export const handed = (name, o = {}) => ({ name, where: 'bg', at: min(12), pane: null, server: null, jobId: null, agentId: null, ...o })
export const pastePictures = async (t, selector, kinds, type = 'image/png') => {
  await readable(t)
  await t.page.evaluate(async ([selector, kinds, type]) => {
  const dt = new DataTransfer()
  for (const kind of kinds) {
    const c = document.createElement('canvas')
    c.width = 960; c.height = 600
    const x = c.getContext('2d')
    const box = (color, ...r) => { x.fillStyle = color; x.fillRect(...r) }
    const text = (s, l, y, size, color, weight = 400) => { x.font = `${weight} ${size}px "Noto Sans", sans-serif`; x.fillStyle = color; x.fillText(s, l, y) }
    box('#f6f7f9', 0, 0, 960, 600); box('#1f3a5f', 0, 0, 960, 64)
    text(kind === 'export' ? 'Exports' : 'Orders', 32, 42, 26, '#ffffff', 700)
    if (kind === 'export') {
      text('orders-2026.csv', 48, 130, 22, '#222222', 600); text('Preparing 52,318 rows', 48, 166, 18, '#667085')
      box('#dfe3ea', 48, 190, 864, 18); box('#2f7df6', 48, 190, 300, 18)
      for (let i = 0; i < 5; i++) { box('#ffffff', 48, 250 + i * 62, 864, 50); text(`customers-${i + 1}.csv`, 68, 282 + i * 62, 18, '#222222'); text(`${(i + 2) * 3} s`, 820, 282 + i * 62, 18, '#667085') }
    } else {
      const bars = [80, 120, 95, 160, 410, 385, 140]
      bars.forEach((h, i) => { box(h > 300 ? '#e5484d' : '#2f7df6', 80 + i * 118, 520 - h, 70, h); text(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i], 92 + i * 118, 556, 20, '#667085') })
      text('Export time by day, in seconds', 48, 110, 20, '#222222', 600)
    }
    const blob = await new Promise(r => c.toBlob(r, 'image/png'))
    dt.items.add(new File([blob], `${kind}.png`, { type }))
  }
  document.querySelector(selector).dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
}, [selector, kinds, type])
}
