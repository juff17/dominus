import { gallery } from './_gallery.mjs'
export default gallery('foundations', 'Foundations', 'Found', [
  { id: 'color', title: 'Color', about: 'Every color comes from theme.css. Use the variable, never the hex value.', code: ['theme.css'], boards: [
    { id: 'Surfaces', title: 'Surfaces and text', when: 'The backgrounds from back to front, and the text on them.', hash: 'surfaces' },
    { id: 'Accents', title: 'Accent colors', when: 'One brand accent, and one color for each state.', hash: 'accents' },
    { id: 'Roles', title: 'Named roles', when: 'The same colors under the name of their job.', hash: 'roles' },
    { id: 'States', title: 'States', when: 'The glyph, color and wash of each state.', hash: 'states' } ] },
  { id: 'type', title: 'Type and shape', about: 'Text sizes, corners, space and shadows, measured from the stylesheets.', code: ['theme.css', 'app.css'], boards: [
    { id: 'Type', title: 'Type', when: 'Every text size and where it goes.', hash: 'type' },
    { id: 'Shape', title: 'Corners, space and shadow', when: 'The sizes to pick from.', hash: 'shape' },
    { id: 'Code-Colors', title: 'Code colors', when: 'The eleven themes for code in diffs.', hash: 'codeThemes' } ] },
  { id: 'icons', title: 'Icons', about: 'Look here before you draw a new one. An icon is a path on a 24 grid in ICON, shown with <Icon />.', code: ['ui.tsx', 'screens/automation-art.tsx', '../gear.ts'], boards: [
    { id: 'Icons', title: 'Every icon', when: 'All the names in ICON.', hash: 'icons' },
    { id: 'Marks', title: 'Logo and small marks', when: 'The gear, the automation answers and the field icons.', hash: 'marks' } ] },
])
