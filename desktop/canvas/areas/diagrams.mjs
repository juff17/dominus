import { ok, fail, PENDING, go } from '../world.mjs'
import { toastOnly } from './toast-data.mjs'
import { readable } from './blob-data.mjs'
const CHECKOUT = `flowchart TD
  A[Checkout request] --> B{Payment ok?}
  B -- yes --> C[Create order]
  B -- no --> D{Tries left?}
  D -- yes --> E[Wait with backoff]
  E --> A
  D -- no --> F[Mark as failed]
  C --> G[Send receipt]
  F --> H[Tell support]`
const STATES = `stateDiagram-v2
  [*] --> Pending
  Pending --> Paid: payment ok
  Pending --> Retrying: payment failed
  Retrying --> Paid: payment ok
  Retrying --> Failed: no tries left
  Paid --> [*]
  Failed --> [*]`
const SEQUENCE = `sequenceDiagram
  participant W as Web
  participant A as API
  participant S as Storage
  W->>A: Start export
  A->>S: Open a file
  loop Every 1,000 rows
    A->>S: Write a part
  end
  S-->>A: File link
  A-->>W: Export ready`
const WIDE = `flowchart LR
  A[Push] --> B[Lint] --> C[Unit tests] --> D[Build image] --> E[Scan image] --> F[Deploy to staging] --> G[Smoke tests] --> H[Approve] --> I[Deploy to prod] --> J[Watch errors]`
const TALL = `flowchart TD
  A[Open the export page] --> B[Pick a date range] --> C[Count the rows] --> D[Queue the job] --> E[Read 1,000 rows] --> F[Write them to the file] --> G[Save the place] --> H[Close the file] --> I[Make a link] --> J[Send the email] --> K[Remove the file after a week]`
const BROKEN = `flowchart TD
  A[Start --> B{Ready?}
  B --> C[Stop]`
const box = (x, y, w, title, sub, color) => `<rect x="${x}" y="${y}" width="${w}" height="76" rx="12" fill="#161818" stroke="${color}" stroke-width="1.5"/><text x="${x + 18}" y="${y + 32}" fill="#d9e9e3" font-size="16" font-weight="600">${title}</text><text x="${x + 18}" y="${y + 55}" fill="#a2bdb5" font-size="13">${sub}</text>`
const arrow = d => `<path d="${d}" fill="none" stroke="#8aa59d" stroke-width="1.5" marker-end="url(#tip)"/>`
const PARTS = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 980 560" font-family="Noto Sans, sans-serif">
<defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#8aa59d"/></marker></defs>
<text x="40" y="48" fill="#d9e9e3" font-size="22" font-weight="700">How the tokenizer reads a file</text>
<text x="40" y="74" fill="#a2bdb5" font-size="14">One chunk at a time, so memory stays flat</text>
<rect x="320" y="110" width="340" height="400" rx="16" fill="none" stroke="#bb9ee2" stroke-dasharray="6 6"/>
<text x="340" y="138" fill="#bb9ee2" font-size="13" font-weight="600">TOKENIZER</text>
${box(40, 160, 210, 'File stream', '64 KB chunks', '#86afe2')}${box(350, 160, 280, 'Scanner', 'Finds where a token ends', '#5fcca9')}${box(350, 280, 280, 'State table', 'Strings, comments, numbers', '#5fcca9')}${box(350, 400, 280, 'Carry over', 'A token cut by the chunk edge', '#e6d27c')}${box(730, 160, 210, 'Parser', 'Takes one token at a time', '#86afe2')}
${arrow('M250 198H346')}${arrow('M630 198H726')}${arrow('M490 236V276')}${arrow('M490 356V396')}${arrow('M350 438H306V216H346')}
</svg>`
const NO_SIZE = '<svg xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="200" height="80"/></svg>'
const NO_SVG = '<g><rect x="10" y="10" width="200" height="80"/></g>'
const d = (id, title, kind, o = {}) => ({ id, title, width: 900, height: 600, kind, path: `/home/dev/.local/state/dominus/diagrams/${id}.png`, ...o })
const SOURCES = { 'd-checkout': ['mermaid', CHECKOUT], 'd-states': ['mermaid', STATES], 'd-export': ['mermaid', SEQUENCE], 'd-parts': ['svg', PARTS], 'd-pipe': ['mermaid', WIDE], 'd-steps': ['mermaid', TALL], 'd-broken': ['mermaid', BROKEN], 'd-nosize': ['svg', NO_SIZE], 'd-nosvg': ['svg', NO_SVG] }
const session = (id, title, diagrams, o = {}) => ({ id, title, isOpen: true, isInHistory: false, diagrams, ...o })
const CLOSED = { isOpen: false, isInHistory: true }
const sessions = () => [
  session('a-checkout', 'Retry failed checkouts', [d('d-checkout', 'Retry a failed checkout', 'mermaid'), d('d-states', 'States of a payment', 'mermaid')]),
  session('a-export', 'Slow CSV export', [d('d-export', 'Stream the export', 'mermaid')]),
  session('a-parser', 'Streaming tokenizer', [d('d-parts', 'How the tokenizer reads a file', 'svg')]),
  session('s-pipeline', 'Faster deploy pipeline', [d('d-pipe', 'From push to prod', 'mermaid')], CLOSED),
  session('s-report', 'Closed session', [d('d-steps', 'Steps of an export', 'mermaid')], { ...CLOSED, isInHistory: false }),
]
const at = (agentId, id) => go({ screen: 'diagrams', agentId, id })
const list = (w, all) => { w.replies['GET /v1/diagrams'] = ok({ sessions: all }) }
const GONE = fail(404, 'That diagram is gone.')
const zoomIn = async (t, n, name = 'Zoom in') => { for (let i = 0; i < n; i++) await t.button(name, { exact: true }).click() }
const told = async t => { await t.page.waitForFunction(() => document.querySelector('section[aria-label]:has(> header.head) > div > .banner')?.textContent); await t.settle(150) }
const PLAIN = { size: [1440, 620], pad: 0 }
const drawn = async t => { await readable(t); await t.page.locator('[data-testid=diagram-image]').waitFor(); await t.settle(300) }
const VIEW = 'section[aria-label]:has(> header.head)'
const tab = (w, diagrams) => { w.replies['GET /v1/agents/*/diagrams'] = ok({ diagrams }); w.replies['GET /v1/agents/*/terminal'] = ok({ argv: ['claude', 'attach'], cwd: '/home/dev/projects/api' }) }

export default {
  id: 'diagrams', name: 'Diagrams', prefix: 'Dia', hash: at('a-checkout', 'd-checkout'),
  world: w => {
    list(w, sessions())
    for (const [id, [kind, source]] of Object.entries(SOURCES)) w.replies[`GET /v1/agents/*/diagrams/${id}/source`] = ok({ kind, source })
    w.replies['GET /v1/agents/*/diagrams/*/image'] = GONE
  },
  sections: [
    {
      id: 'view', title: 'Look at a diagram', about: 'Every diagram your agents drew, grouped by session. Open it with Diagrams in the sidebar.',
      code: ['screens/diagrams.tsx', 'drawing.ts', 'backend/daemon/diagrams.ts', 'backend/services/diagram-store.ts'],
      boards: [
        { id: 'Mermaid', title: 'A Mermaid diagram', when: 'You open a flowchart that an agent wrote in Mermaid. It is the first of six, so the back arrow is off.', act: drawn },
        { id: 'Svg', title: 'A drawn SVG picture', when: 'You open a picture that an agent placed by hand as SVG.', hash: at('a-parser', 'd-parts'), act: drawn },
        { id: 'Wide', title: 'A wide one from a closed session', when: 'The session has ended but is still in history, so Go to session opens it there. The picture shrinks to the width of the window.', hash: at('s-pipeline', 'd-pipe'), act: drawn },
        { id: 'Tall', title: 'A tall one whose session is gone', when: 'The session is not in history any more, so there is no Go to session. The picture shrinks to the height of the window.', hash: at('s-report', 'd-steps'), act: drawn },
        { id: 'Zoomed', title: 'Zoomed in and scrolled', when: 'You pressed plus three times and scrolled down. The number shows the zoom, and Fit goes back.', act: async t => { await drawn(t); await zoomIn(t, 3); await t.page.locator('[data-testid=diagram-image]').evaluate(i => { i.parentElement.scrollTop = 260 }); await t.settle(200) } },
        { id: 'ZoomedMost', title: 'Zoomed in as far as it goes', when: 'You pressed plus until it stopped at 400%.', ...PLAIN, clip: VIEW, act: async t => { await drawn(t); await zoomIn(t, 13) } },
        { id: 'ZoomedOut', title: 'Zoomed out as far as it goes', when: 'You pressed minus until it stopped at 25%.', ...PLAIN, clip: VIEW, act: async t => { await drawn(t); await zoomIn(t, 4, 'Zoom out') } },
        { id: 'Drawing', title: 'Before the picture is there', when: 'You just picked the diagram and its source is still on its way.', size: [1440, 620], clip: VIEW, pad: 0, replies: { 'GET /v1/agents/*/diagrams/d-checkout/source': PENDING } },
      ],
    },
    {
      id: 'actions', title: 'Copy, find and remove', about: 'Copy the picture, open the folder it is saved in, or remove it from the list.',
      code: ['screens/diagrams.tsx', 'drawing.ts', 'main/main.ts', 'backend/daemon/diagrams.ts'],
      boards: [
        { id: 'Copied', title: 'Copied: toast', when: 'You press the copy button. The picture goes to the clipboard as a PNG.', act: async t => { await drawn(t); await t.button('Copy image').click(); await t.page.locator('[data-testid=toast]').waitFor() } },
        { id: 'Copying', title: 'Copying', when: 'You pressed the copy button and the picture is not on the clipboard yet. The button is off until then.', crop: `${VIEW} > header`, act: async t => { await drawn(t); t.reply('GET /v1/agents/*/diagrams/d-checkout/source', PENDING); await t.button('Copy image').click() } },
        { id: 'CopyFailed', title: 'Not copied: toast', when: 'Both the source and the saved image were deleted after you opened the diagram.', act: async t => { await drawn(t); t.reply('GET /v1/agents/*/diagrams/d-checkout/source', GONE); await t.button('Copy image').click(); await t.page.locator('[data-testid=toast]').waitFor() } },
        { id: 'CopyRefused', title: 'Clipboard refused it: toast', when: 'The picture is too large for the clipboard.', world: w => { w.app.clipboardImage = 'not a picture' }, ...toastOnly(async t => { await drawn(t); await t.button('Copy image').click(); await t.page.locator('[data-testid=toast]').waitFor() }) },
        { id: 'FolderGone', title: 'Folder not opened: toast', when: 'You press the folder button, but the saved image was deleted from disk.', world: w => { w.open.reveal = 'That file is gone.' }, act: async t => { await drawn(t); await t.button('Open folder').click(); await t.settle(200) } },
        { id: 'RowHover', title: 'Remove button on a row', when: 'You point at a row in the list. The cross removes that diagram for good, after it asks.', crop: 'aside[aria-label=Diagrams]', hover: true, act: async t => { await drawn(t); await t.page.locator('[data-diagram=d-export]').hover() } },
        { id: 'RemoveAsk', title: 'Remove question', when: 'You press the cross on a row.', act: async t => { await drawn(t); await t.button('Remove Retry a failed checkout').click() } },
        { id: 'RemoveRefused', title: 'Already removed: toast', when: 'You remove a diagram that another window removed a moment ago.', replies: { 'DELETE /v1/agents/*/diagrams/*': GONE }, act: async t => { await drawn(t); await t.button('Remove Retry a failed checkout').click(); await t.page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click() } },
      ],
    },
    {
      id: 'wrong', title: 'Nothing to show, or it went wrong', about: 'What you see before any agent has drawn, while the list loads, and when a picture cannot be drawn.',
      code: ['screens/diagrams.tsx', 'drawing.ts', 'backend/daemon/diagrams.ts'],
      boards: [
        { id: 'Empty', title: 'No diagrams yet', when: 'No agent has drawn anything, or you removed the last one.', hash: go({ screen: 'diagrams' }), world: w => list(w, []) },
        { id: 'Loading', title: 'Reading the list', when: 'The window just opened and the list has not arrived yet.', replies: { 'GET /v1/diagrams': PENDING } },
        { id: 'Failed', title: 'The list could not be read', when: 'The daemon failed while it read the saved diagrams.', replies: { 'GET /v1/diagrams': fail(500, 'Something went wrong') } },
        { id: 'DrawFailed', title: 'Mermaid cannot read the source', when: 'The agent wrote a diagram with a mistake in it and there is no saved image to fall back on. The message says where.', hash: at('a-checkout', 'd-broken'), world: w => { const s = sessions(); s[0].diagrams.push(d('d-broken', 'When to retry', 'mermaid', { path: '' })); list(w, s) }, act: told },
        { id: 'NoSize', title: 'A drawing with no size', when: 'The SVG does not say how big it is, so it cannot be shown.', hash: at('a-parser', 'd-nosize'), ...PLAIN, clip: VIEW, world: w => { const s = sessions(); s[2].diagrams.push(d('d-nosize', 'Token kinds', 'svg', { path: '' })); list(w, s) }, act: told },
        { id: 'NoSvg', title: 'A drawing that is not an SVG', when: 'The agent saved something that has no SVG in it.', hash: at('a-parser', 'd-nosvg'), ...PLAIN, clip: VIEW, world: w => { const s = sessions(); s[2].diagrams.push(d('d-nosvg', 'Token kinds', 'svg', { path: '' })); list(w, s) }, act: told },
        { id: 'NoMermaid', title: 'Mermaid did not load', when: 'The file that draws Mermaid diagrams is missing from the app, and there is no saved image.', ...PLAIN, clip: VIEW, world: w => { const s = sessions(); s[0].diagrams[0].path = ''; list(w, s) }, act: async t => { await t.page.route('**/mermaid.min.js', r => r.abort()); await readable(t); await told(t) } },
        { id: 'ImageGone', title: 'The image is gone', when: 'An old diagram has no source, only a saved image, and that file was deleted. The folder button is off.', hash: at('s-pipeline', 'd-old'), size: [1440, 620], clip: VIEW, pad: 0, world: w => { const s = sessions(); s[3].diagrams.push(d('d-old', 'Old deploy steps', undefined, { path: '' })); list(w, s) }, act: told },
        { id: 'ImageUnread', title: 'The image could not be read', when: 'An old diagram has only a saved image and the daemon failed while it read it.', hash: at('s-pipeline', 'd-old'), ...PLAIN, clip: VIEW, replies: { 'GET /v1/agents/*/diagrams/*/image': fail(500, 'Something went wrong') }, world: w => { const s = sessions(); s[3].diagrams.push(d('d-old', 'Old deploy steps')); list(w, s) }, act: told },
      ],
    },
    {
      id: 'session', title: 'In the session', about: 'The same diagrams next to the agent that drew them. Open the Diagrams tab of a session.',
      code: ['screens/diagrams.tsx', 'screens/session.tsx'],
      boards: [
        { id: 'Session', title: 'Diagrams tab of a session', when: 'You open the Diagrams tab. It starts on the newest one, and Full view opens it on the Diagrams page.', hash: go({ screen: 'session', agentId: 'a-checkout', tab: 'diagrams' }), world: w => tab(w, sessions()[0].diagrams), act: drawn },
        { id: 'Session-Many', title: 'Many diagrams in one session', when: 'The session drew more diagrams than fit, so the strip scrolls to the one you see. It is the last, so the next arrow is off.', hash: go({ screen: 'session', agentId: 'a-checkout', tab: 'diagrams' }), world: w => tab(w, [...['Where a retry starts', 'Queue and workers', 'What the customer sees', 'Error codes', 'Backoff over time'].map((x, i) => d(`d-more-${i}`, x, 'mermaid')), ...sessions()[0].diagrams]), act: async t => { await drawn(t); await t.button('Previous diagram').click(); await t.button('Next diagram').click(); await t.page.locator('[data-testid=diagram-image]').waitFor(); await t.settle(300) } },
        { id: 'Session-Empty', title: 'The last one was removed', when: 'You were on the Diagrams tab when its last diagram was removed.', hash: go({ screen: 'session', agentId: 'a-checkout', tab: 'diagrams' }), world: w => tab(w, []) },
      ],
    },
    {
      id: 'narrow', title: 'Narrow windows and long lists', about: 'How the page fits a small main window and a small window of its own.',
      code: ['screens/diagrams.tsx', 'screens/popout.tsx'],
      boards: [
        { id: 'Narrow', title: 'Smallest main window, long list', when: 'The main window is at its smallest and the list is longer than the screen. Long names are cut short.', size: [960, 600], act: drawn, world: w => {
          const s = sessions()
          s[0].diagrams = [d('d-checkout', 'Retry a failed checkout with backoff and tell support', 'mermaid'), d('d-states', 'States of a payment from pending to paid or failed', 'mermaid')]
          s[4].diagrams.push(...['Rows per second', 'Where the memory goes', 'Export job lifetime', 'Queue and workers', 'File cleanup'].map((x, i) => d(`d-more-${i}`, x, 'mermaid')))
          list(w, s)
        } },
        { id: 'Narrow-Own', title: 'In a small window of its own', when: 'You opened Diagrams in its own window and made it as narrow as it goes.', size: [420, 720], hash: 'pop/page/diagrams', act: drawn },
      ],
    },
  ],
}
