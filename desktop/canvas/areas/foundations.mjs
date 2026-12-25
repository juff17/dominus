import { gallery } from './_gallery.mjs'
export default gallery('foundations', 'Foundations', 'Found', [
  { id: 'color', title: 'Color', about: 'Every color comes from theme/verdigris.json. Use the name of its job, never the hex value. Change it there and the whole app follows.', code: ['../../../theme/verdigris.json', 'states.ts'], boards: [
    { id: 'Surfaces', title: 'Surfaces and text', when: 'The backgrounds from back to front, and the text on them.', hash: 'surfaces' },
    { id: 'Accents', title: 'Accent and tones', when: 'One main color, and one for each state.', hash: 'accents' },
    { id: 'Tints', title: 'Tints', when: 'The wash, fill and line of each tone.', hash: 'tints' },
    { id: 'Palette', title: 'Palette', when: 'The raw colors behind the names.', hash: 'palette' },
    { id: 'States', title: 'States', when: 'The glyph, color and name of each state.', hash: 'states' } ] },
  { id: 'type', title: 'Type and shape', about: 'Text sizes, corners, shadows and layers, read from the theme file.', code: ['../../../theme/verdigris.json', 'app.css'], boards: [
    { id: 'Type', title: 'Type', when: 'Every text size and where it goes.', hash: 'type' },
    { id: 'Shape', title: 'Corners, space and shadow', when: 'The sizes to pick from.', hash: 'shape' },
    { id: 'Code-Colors', title: 'Code colors', when: 'The eleven themes for code in diffs.', hash: 'codeThemes' } ] },
  { id: 'icons', title: 'Icons', about: 'Look here before you draw a new one. An icon is a path on a 24 grid in ICON, shown with <Icon />.', code: ['ui.tsx', 'screens/automation-art.tsx', '../gear.ts'], boards: [
    { id: 'Icons', title: 'Every icon', when: 'All the names in ICON.', hash: 'icons' },
    { id: 'Marks', title: 'Logo and small marks', when: 'The gear, the automation answers and the field icons.', hash: 'marks' } ] },
])
