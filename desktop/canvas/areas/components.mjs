import { gallery } from './_gallery.mjs'
export default gallery('components', 'Components', 'Comp', [
  { id: 'controls', title: 'Controls', about: 'What you click, pick and type in. Each one is a real component or class in the app, named in green, so a new screen starts from these.', code: ['ui.tsx', 'parts.tsx', 'app.css'], boards: [
    { id: 'Buttons', title: 'Buttons', when: 'Every button, each normal, hovered, focused and disabled.', hash: 'buttons' },
    { id: 'Icon-Buttons', title: 'Icon buttons and links', when: 'Buttons without a box.', hash: 'iconButtons' },
    { id: 'Choose', title: 'Choosing one', when: 'Segmented control, radio buttons and dropdown.', hash: 'choose' },
    { id: 'Dropdown', title: 'Dropdown, open', when: 'You opened a dropdown.', hash: 'dropdown', act: async t => { await t.page.locator('select.field').last().click() }, also: [] , crop: '.gal', clip: null },
    { id: 'Switches', title: 'Switches and checkboxes', when: 'On, off and disabled.', hash: 'switches' },
    { id: 'Fields', title: 'Text fields', when: 'Every box you can type in.', hash: 'fields' },
    { id: 'Tabs', title: 'Tabs', when: 'On a page, and in Logs.', hash: 'tabs' } ] },
  { id: 'labels', title: 'Labels and status', about: 'The small pieces that say what something is and how it’s doing.', code: ['parts.tsx', 'states.ts', 'ui.tsx', 'screens/roles.tsx', 'screens/wheel.tsx', 'app.css'], boards: [
    { id: 'Pills', title: 'Pills and tags', when: 'Every small label, and what each one is for.', hash: 'pills' },
    { id: 'Sidebar-Counts', title: 'Sidebar counts', when: 'What each color counts.', hash: 'badges' },
    { id: 'Agent-Name', title: 'Agent name', when: 'An agent’s title with its role and refs.', hash: 'agents' },
    { id: 'Glyphs', title: 'State box and context ring', when: 'State at a glance.', hash: 'glyphs' },
    { id: 'Wheel', title: 'Pipeline wheel', when: 'Every pipeline state.', hash: 'wheel' },
    { id: 'Hints', title: 'Hints and empty states', when: 'Text that explains or fills an empty part.', hash: 'notes' } ] },
  { id: 'rows', title: 'Cards, lists and panes', about: 'How things are laid out once there’s more than one of them.', code: ['sidegroup.tsx', 'paging.tsx', 'split.tsx', 'app.css'], boards: [
    { id: 'Cards', title: 'Cards', when: 'One thing you can open.', hash: 'cards' },
    { id: 'Side-List', title: 'Side list', when: 'Groups that fold, and how long lists end.', hash: 'sideLists' },
    { id: 'Table', title: 'Table', when: 'Rows with the same facts. The second row is hovered.', hash: 'table' },
    { id: 'Split', title: 'Split panes', when: 'Both open, and one folded.', hash: 'split' },
    { id: 'Images', title: 'Pasted images', when: 'You pasted two images.', hash: 'images' },
    { id: 'Text', title: 'Formatted text', when: 'Markdown from a ticket or a comment.', hash: 'text' } ] },
  { id: 'overlays', title: 'Dialogs, menus and messages', about: 'What appears over the screen. A toast is for something that just happened, a banner for a problem that lasts, and a question for anything you can’t undo.', code: ['parts.tsx', 'ui.tsx', 'screens/moreactions.tsx', 'main.tsx', 'app.css'], boards: [
    { id: 'Dialog', title: 'Dialog', when: 'A form over the screen.', hash: 'dialog' },
    { id: 'Question', title: 'Question', when: 'The app asks before it does something you can’t undo.', hash: 'question', size: [620, 400], crop: [0, 0, 620, 400], clip: null },
    { id: 'Menu', title: 'Menu', when: 'The ⋯ menu, and a menu that picks one.', hash: 'menu' },
    { id: 'Toasts', title: 'Toasts', when: 'It worked, it didn’t, and one with a link.', hash: 'toasts' },
    { id: 'Banners', title: 'Banners', when: 'A problem that lasts.', hash: 'banners' },
    { id: 'Notices', title: 'Notices', when: 'Something that waits for you.', hash: 'notices' } ] },
])
