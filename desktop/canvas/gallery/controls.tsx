import { CloseButton, Check, Pill, RemoveButton, Stepper } from '../../src/renderer/parts.tsx'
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
export const controls: Record<string, Story> = {
  buttons: { title: 'Buttons', from: 'app.css .b', use: 'Each row reads: normal, hovered, focused, disabled. One filled button per view, at the right end, for the thing you came to do. Everything else is a line button.', cells: [
    cell('Main action', 'b b-fill', four('b b-fill', 'Start agent'), 'One per form or pane.'),
    cell('Other action', 'b b-line', four('b b-line', 'Cancel'), 'The default button.'),
    cell('Suggested action', 'b b-accent', four('b b-accent', 'Review'), 'Opens the thing a row is about, or a step the app asks for.'),
    cell('Quiet action', 'b b-quiet', four('b b-quiet', 'Open in Logs'), 'Beside other buttons, in a toolbar or a card’s foot.'),
    cell('Needs you', 'b b-warn', four('b b-warn', 'Run it'), 'Runs something that waits for you, such as a manual job.'),
    cell('Dangerous', 'b b-danger', four('b b-danger', 'Stop agent', ICON.stop), 'Stops or deletes something.'),
    cell('Big', 'b b-fill b-big', four('b b-fill b-big', 'Start agent'), 'New agent and New session in the sidebar, and the foot of a form.'),
    cell('Small', 'b b-line b-small', four('b b-line b-small', 'Retry'), '22 pixels high, for rows of PRs and pipelines.'),
    cell('With an icon', 'b b-line + <Icon size={14} width={2} />', four('b b-line', 'Editor', ICON.code)),
    cell('Chosen', 'b b-line, aria-pressed', <button type="button" class="b b-line" aria-pressed="true">Side by side</button>),
  ] },
  iconButtons: { title: 'Icon buttons and text links', from: 'app.css, parts.tsx, screens/wheel.tsx', use: 'An icon on its own always has an aria-label and a title. A text link is a real button with the look taken off.', cells: [
    cell('Icon button', 'icon-btn', <>{[ICON.refresh, ICON.copy, ICON.popOut].map(d => <button key={d} type="button" class="icon-btn" aria-label="Icon"><Icon d={d} size={14} width={2} /></button>)}<button type="button" class="icon-btn is-hover" aria-label="Hovered"><Icon d={ICON.refresh} size={14} width={2} /></button></>, 'The last one is hovered.'),
    cell('Small icon button', 'icon-btn small', <><button type="button" class="icon-btn small" aria-label="Add"><Icon d={ICON.plus} size={12} width={2.2} /></button><button type="button" class="icon-btn small is-hover" aria-label="Add, hovered"><Icon d={ICON.plus} size={12} width={2.2} /></button></>, 'In a row or beside a heading.'),
    cell('Close', '<CloseButton />', <><CloseButton onClick={no} /><CloseButton isSmall onClick={no} /></>, 'Closes a dialog, a panel or a notice. Nothing is lost.'),
    cell('Remove or stop', '<RemoveButton label />', <><RemoveButton label="Remove" onClick={no} /><RemoveButton label="Remove" isSmall onClick={no} /><button type="button" class="icon-btn stops is-hover" aria-label="Remove, hovered"><Icon d={ICON.close} size={14} width={2.2} /></button></>, 'Turns red under the pointer, as the last one shows.'),
    cell('More actions', 'icon-btn + ICON.more', <><button type="button" class="icon-btn" aria-label="More"><Icon d={ICON.more} size={14} width={4} /></button><button type="button" class="icon-btn" aria-haspopup="menu" aria-expanded="true" aria-label="More, open"><Icon d={ICON.more} size={14} width={4} /></button></>, 'The second one has its menu open.'),
    cell('Open link', '<OpenIcon url label />', <OpenIcon url="https://example.com" label="Open" />, 'Beside a PR or a pipeline in a row.'),
    cell('One before, one after', '<Stepper prev next at of />', <><Stepper prev={{ label: 'Previous', onClick: no }} next={{ label: 'Next', onClick: no }} at={2} of={5} /><Stepper isVertical prev={{ label: 'Previous change', onClick: no, disabled: true }} next={{ label: 'Next change', onClick: no }} /></>),
    cell('Window buttons', 'win-btn', <span style={{ display: 'flex', height: 32 }}><button type="button" class="win-btn" aria-label="Terminal"><Icon d={ICON.terminal} size={15} /></button><button type="button" class="win-btn on" aria-label="Terminal, open"><Icon d={ICON.terminal} size={15} /></button><button type="button" class="win-btn close is-hover" aria-label="Close"><Icon d={ICON.close} size={14} /></button></span>, 'Normal, on, and Close hovered.'),
    cell('Text link', 'text-link', <><button type="button" class="text-link">Open Monitors</button><button type="button" class="text-link is-hover">Open Monitors</button></>, 'Goes somewhere, or undoes something.'),
    cell('Quiet link', 'link quiet-link', <span class="sub"><button type="button" class="link quiet-link">Reply</button></span>, 'Inside a line of text or under a comment.'),
    cell('Show more', 'link more-btn', <><button type="button" class="link more-btn">Show 10 more</button><button type="button" class="link more-btn is-hover">Show 10 more</button></>, 'Under a long list. The second one is hovered.'),
  ] },
  choose: { title: 'Choosing one', from: 'ui.tsx Seg, Radios, Pick', use: 'Pick decides for you: up to four options are radio buttons, five or more are a dropdown. Seg is for switching the view you’re looking at, never for a setting.', cells: [
    cell('Segmented control', '<Seg />', <Seg label="View" value="Lanes" options={['Lanes', 'List'] as const} onChange={no} />, 'Switches a view.'),
    cell('Show or hide', 'toggle-pill', <><button type="button" class="toggle-pill" aria-pressed="true" data-tone="warn">▲ 2 need you</button><button type="button" class="toggle-pill" aria-pressed="false" data-tone="info">✻ 3 working</button><button type="button" class="toggle-pill" aria-pressed="true">api</button></>, 'Each one turns on and off by itself: the Board’s counts, log levels, recent folders.'),
    cell('Segmented, no room', '<Seg /> folds by itself', <div style={{ width: 120 }}><Seg label="Show" value="Everything" options={['Everything', 'Mine', 'Reviewer', 'Finished'] as const} onChange={no} /></div>, 'A bar that doesn’t fit becomes a dropdown.'),
    cell('Radio buttons', '<Radios /> or <Pick />', <Radios label="Branch" value="Own worktree" options={['Own worktree', 'Current branch'] as const} onChange={no} />),
    cell('Radio buttons, no room', 'radios-stacked', <div style={{ width: 190 }}><Radios label="Sandbox" value="As each switch says" options={['As each switch says', 'All of them', 'None of them'] as const} onChange={no} /></div>, 'They stack when the line is too narrow.'),
    cell('Dropdown', '<Pick /> · select.field', <Pick label="Model" value="opus" options={['default', 'fable', 'opus', 'sonnet', 'haiku'] as const} onChange={no} />),
    cell('Dropdown, disabled', 'select.field disabled', <select class="field" disabled aria-label="Model"><option>Opus</option></select>),
  ] },
  dropdown: { title: 'Dropdown, open', from: 'app.css select.field::picker(select)', use: 'Every dropdown in the app shares this list: a dark panel, the picked row tinted with the accent and a tick on the right.', width: 620, body: () => <div style={{ height: 190 }}><Pick label="Effort" value="medium" options={['low', 'medium', 'high', 'xhigh', 'max'] as const} onChange={no} /></div> },
  switches: { title: 'Switches and checkboxes', from: 'ui.tsx Switch, parts.tsx Check', use: 'A switch turns a setting on or off at once. A checkbox picks things from a list, or goes with a form you still have to send.', cells: [
    cell('Switch, off', '<Switch on={false} />', <Switch label="Sandbox" on={false} onChange={no}>Run in the sandbox</Switch>),
    cell('Switch, on', '<Switch on />', <Switch label="Sandbox" on onChange={no}>Run in the sandbox</Switch>),
    cell('Switch, disabled', '<Switch disabled />', <><Switch label="Sandbox" on={false} disabled onChange={no}>Run in the sandbox</Switch><Switch label="Sandbox" on disabled onChange={no}>Run in the sandbox</Switch></>),
    cell('Checkbox', '<Check on />', <><Check on={false} onChange={no}>Viewed</Check><Check on onChange={no}>Viewed</Check><Check on={false} disabled onChange={no}>Viewed</Check></>),
  ] },
  fields: { title: 'Text fields', from: 'app.css .field, .textarea', use: 'Fields are darker than the page. The line takes the accent while you type.', cells: [
    cell('Search', '<Search />', <><Search label="Filter agents" value="" onInput={no} width={240} /><Search label="Filter agents" value="checkout" onInput={no} width={240} /></>),
    cell('Field', 'label.field > input', <><label class="field" style={{ width: 240 }}><input aria-label="Name" placeholder="https://your-site.atlassian.net" /></label><label class="field is-focus-within" style={{ width: 240 }}><input aria-label="Name" value="https://acme.atlassian.net" /></label></>, 'The second one has focus.'),
    cell('Folder or file', '<FolderField />', <div style={{ width: 420 }}><FolderField label="Folder" value="/home/dev/projects/api" onChange={no} /></div>, 'Type a path and pick from the list under it. Its open list is on the New agent page.'),
    cell('Refused', 'field-err', <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}><label class="field" style={{ width: 240 }}><input aria-label="Name" value="~/projects/apii" /></label><span class="field-err">There’s no folder ~/projects/apii.</span></div>, 'The reason sits under the field.'),
    cell('A list of values', 'chip-edit', <span class="chip-edit mono">gitlab.acme.dev<RemoveButton label="Remove gitlab.acme.dev" isSmall onClick={no} /></span>, 'Values you typed in Settings.'),
    cell('Long text', 'textarea.textarea', <textarea class="textarea" rows={3} aria-label="Reply" value={'Done: the image is cached per branch.\nThe first run still builds it.'} />, 'Replies and prompts you edit.', true),
    cell('Message to an agent', '<PromptBox />', <div style={{ width: 460 }}><PromptBox label="Task" value="" rows={3} placeholder="What should it do?" onChange={no}><span class="sub" style={{ fontSize: 'var(--text-xs)' }}>Paste images to attach them</span></PromptBox></div>, 'Shared by every box that talks to an agent. Adds a microphone when dictation is on. Its other states are on the New agent page.', true),
  ] },
  tabs: { title: 'Tabs', from: 'app.css .tabs', use: 'Tabs switch between the parts of a page. The first one is picked. The count stays quiet unless something needs you.', cells: [
    cell('Screen tabs', '.tabs > .tab', <div class="tabs" role="tablist" style={{ width: 460 }}><button type="button" class="tab" role="tab" aria-selected="true">Running <Pill>4</Pill></button><button type="button" class="tab" role="tab" aria-selected="false">PRs <Pill>12</Pill></button><button type="button" class="tab" role="tab" aria-selected="false">Pipelines <Pill tone="warn">3</Pill></button></div>),
    cell('Logs tabs', '<Tabs at="live" />', <Tabs at="live" />),
  ] },
}
