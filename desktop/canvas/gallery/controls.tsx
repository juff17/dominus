import { ICON, Icon, Pick, Radios, Search, Seg, Switch } from '../../src/renderer/ui.tsx'
import { PromptBox } from '../../src/renderer/dictation/promptbox.tsx'
import { FolderField } from '../../src/renderer/screens/folderfield.tsx'
import { OpenIcon } from '../../src/renderer/screens/wheel.tsx'
import { Tabs } from '../../src/renderer/screens/logs/tabs.tsx'
import { type Story, cell } from './parts.tsx'
const no = () => {}
const four = (cls: string, text: string, icon?: string) => {
  const inner = <>{icon && <Icon d={icon} size={14} width={2} />}{text}</>
  return <><button type="button" class={cls}>{inner}</button><button type="button" class={`${cls} is-hover`}>{inner}</button><button type="button" class={`${cls} is-focus-visible`}>{inner}</button><button type="button" class={cls} disabled>{inner}</button></>
}
const tick = (props: Record<string, unknown>) => (
  <label class="cd-check">
    <input type="checkbox" style={{ margin: 0, accentColor: 'var(--patina)' }} {...props} /> Viewed
  </label>
)

export const controls: Record<string, Story> = {
  buttons: { title: 'Buttons', from: 'app.css .b', use: 'Each row reads: normal, hovered, focused, disabled. One filled button per view, for the thing you came to do. Everything else is a line button.', cells: [
    cell('Main action', 'b b-fill', four('b b-fill', 'Start agent'), 'One per form or pane.'),
    cell('Other action', 'b b-line', four('b b-line', 'Cancel'), 'The default button.'),
    cell('Suggested action', 'b b-accent', four('b b-accent', 'Log in'), 'A step the app asks for, where no main button fits.'),
    cell('Needs you', 'b b-peach', four('b b-peach', 'Run it'), 'Runs something that waits for you, such as a manual job.'),
    cell('Watching', 'b b-rose', four('b b-rose', 'Start a monitor'), 'Monitors and watchers only.'),
    cell('Dangerous', 'b b-danger', four('b b-danger', 'Stop agent', ICON.stop), 'Can’t be undone. Ask first.'),
    cell('Big', 'b b-big b-fill', four('b b-big b-fill', 'Start agent'), 'The footer of a form.'),
    cell('In a table row', 'b b-line pipe-b', four('b b-line pipe-b', 'Retry'), '22px high, for rows in PRs and pipelines.'),
    cell('With an icon', 'b b-line + <Icon>', four('b b-line', 'Editor', ICON.code)),
  ] },
  iconButtons: { title: 'Icon buttons and text links', from: 'app.css, screens/wheel.tsx', use: 'An icon on its own always has an aria-label and a title. A text link is a real button with the look taken off.', cells: [
    cell('Icon button', 'icon-btn', <>{[ICON.close, ICON.refresh, ICON.copy].map(d => <button key={d} type="button" class="icon-btn" aria-label="Icon"><Icon d={d} size={14} width={2.2} /></button>)}<button type="button" class="icon-btn is-hover" aria-label="Hovered"><Icon d={ICON.close} size={14} width={2.2} /></button></>, 'The last one is hovered.'),
    cell('Open in a new window', '<PopPageButton page="…" />', <button type="button" class="icon-btn pop-btn" aria-label="Open in a new window"><Icon d={ICON.popOut} size={15} /></button>, 'Top right of every screen.'),
    cell('Open link', '<OpenIcon url label />', <OpenIcon url="https://example.com" label="Open" />, 'Beside a PR or a pipeline in a row.'),
    cell('Window buttons', 'win-btn', <span style={{ display: 'flex', height: 32 }}><button type="button" class="win-btn" aria-label="Terminal"><Icon d={ICON.terminal} size={15} /></button><button type="button" class="win-btn on" aria-label="Terminal, open"><Icon d={ICON.terminal} size={15} /></button><button type="button" class="win-btn close is-hover" aria-label="Close"><Icon d={ICON.close} size={14} /></button></span>, 'Normal, on, and Close hovered.'),
    cell('Plain link', 'link', <button type="button" class="link" style={{ color: 'var(--patina)', fontWeight: 600 }}>Open Monitors →</button>),
    cell('Quiet link', 'quiet-link', <span class="sub"><button type="button" class="link quiet-link">Add a note</button></span>, 'Inside a line of text.'),
    cell('Show more', 'link more-btn', <><button type="button" class="link more-btn">Show 10 more</button><button type="button" class="link more-btn is-hover">Show 10 more</button></>, 'Under a long list. The second one is hovered.'),
  ] },
  choose: { title: 'Choosing one', from: 'ui.tsx Seg, Radios, Pick', use: 'Pick decides for you: up to four options are radio buttons, five or more are a dropdown. Seg is for switching the view you’re looking at, never for a setting.', cells: [
    cell('Segmented control', '<Seg />', <Seg label="View" value="Lanes" options={['Lanes', 'List'] as const} onChange={no} />, 'Switches a view.'),
    cell('Segmented, no room', '<Seg /> folds by itself', <div style={{ width: 120 }}><Seg label="Show" value="Everything" options={['Everything', 'Mine', 'Reviewer', 'Finished'] as const} onChange={no} /></div>, 'A bar that doesn’t fit becomes a dropdown.'),
    cell('Radio buttons', '<Radios /> or <Pick />', <Radios label="Branch" value="Own worktree" options={['Own worktree', 'Current branch'] as const} onChange={no} />),
    cell('Radio buttons, no room', 'radios-stacked', <div style={{ width: 190 }}><Radios label="Sandbox" value="as each switch says" options={['as each switch says', 'all of them', 'none of them'] as const} onChange={no} /></div>, 'They stack when the line is too narrow.'),
    cell('Dropdown', '<Pick /> · select.field', <Pick label="Model" value="opus" options={['default', 'fable', 'opus', 'sonnet', 'haiku'] as const} onChange={no} />),
    cell('Dropdown, disabled', 'select.field disabled', <select class="field" disabled aria-label="Model"><option>opus</option></select>),
  ] },
  dropdown: { title: 'Dropdown, open', from: 'app.css select.field::picker(select)', use: 'Every dropdown in the app shares this list: a dark panel, the picked row tinted green with a tick on the right.', width: 620, body: () => <div style={{ height: 190 }}><Pick label="Effort" value="medium" options={['low', 'medium', 'high', 'xhigh', 'max'] as const} onChange={no} /></div> },
  switches: { title: 'Switches and checkboxes', from: 'ui.tsx Switch, app.css .cd-check', use: 'A switch turns a setting on or off at once. A checkbox picks things from a list, or goes with a form you still have to send.', cells: [
    cell('Switch, off', '<Switch on={false} />', <Switch label="Sandbox" on={false} onChange={no}>Run in the sandbox</Switch>),
    cell('Switch, on', '<Switch on />', <Switch label="Sandbox" on onChange={no}>Run in the sandbox</Switch>),
    cell('Switch, disabled', '<Switch disabled />', <><Switch label="Sandbox" on={false} disabled onChange={no}>Run in the sandbox</Switch><Switch label="Sandbox" on disabled onChange={no}>Run in the sandbox</Switch></>),
    cell('Checkbox', 'input[type=checkbox], accent patina', <>{tick({})}{tick({ checked: true })}{tick({ disabled: true })}</>),
  ] },
  fields: { title: 'Text fields', from: 'app.css .field, .textarea, .menu-find', use: 'Fields are darker than the page. The line turns patina while you type.', cells: [
    cell('Search', '<Search />', <><Search label="Filter agents" placeholder="Filter by repo, branch, prompt" value="" onInput={no} width={240} /><Search label="Filter agents" value="checkout" onInput={no} width={240} /></>),
    cell('Field', 'label.field > input', <><label class="field" style={{ width: 240 }}><input aria-label="Name" placeholder="https://your-site.atlassian.net" /></label><label class="field is-focus-within" style={{ width: 240 }}><input aria-label="Name" value="https://acme.atlassian.net" /></label></>, 'The second one has focus.'),
    cell('Folder or file', '<FolderField />', <div style={{ width: 420 }}><FolderField label="Folder" value="/home/dev/projects/api" onChange={no} /></div>, 'Type a path and pick from the list under it. Its open list is on the New agent page.'),
    cell('Search in a menu', 'menu-find', <input class="menu-find" style={{ width: 260, marginBottom: 0 }} aria-label="Find" placeholder="Find a person" />),
    cell('Long text', 'textarea.textarea', <textarea class="textarea" rows={3} aria-label="Reply" value={'Done: the image is cached per branch.\nThe first run still builds it.'} />, 'Replies and prompts you edit.', true),
    cell('Message to an agent', '<PromptBox />', <div style={{ width: 460 }}><PromptBox label="Task" value="" rows={3} placeholder="What should it do?" onChange={no}><span class="sub" style={{ fontSize: 11 }}>Paste images</span></PromptBox></div>, 'Shared by every box that talks to an agent. Adds a microphone when dictation is on. Its other states are on the New agent page.', true),
  ] },
  tabs: { title: 'Tabs', from: 'app.css .tabs, logs.css .log-tabs', use: 'The first tab is picked. The count stays quiet unless something needs you.', cells: [
    cell('Screen tabs', '.tabs > .tab', <div class="tabs" role="tablist" style={{ width: 460 }}><button type="button" class="tab" role="tab" aria-selected="true">Running <span class="pill">4</span></button><button type="button" class="tab" role="tab" aria-selected="false">PRs <span class="pill">12</span></button><button type="button" class="tab" role="tab" aria-selected="false">Pipelines <span class="pill">3</span></button></div>),
    cell('Logs tabs', '<Tabs at="live" />', <Tabs at="live" />),
  ] },
}
