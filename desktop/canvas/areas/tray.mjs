const desk = [640, 360]
export default {
  id: 'tray', name: 'Tray and desktop', prefix: 'Tray', entry: 'tray-gallery.html',
  sections: [
    {
      id: 'tray', title: 'Tray icon', about: 'Dominus stays in the system tray after you close its last window. Your desktop draws the panel, the tooltip and the menu in its own style.',
      code: ['../main/main.ts', '../main/tray.ts', '../gear.ts'],
      boards: [
        { id: 'Icon', title: 'Icon in the tray', when: 'Show in the system tray is on and your desktop has a tray. The desktop draws the panel in its own style.', size: desk, hash: 'icon' },
        { id: 'Tooltip', title: 'Pointer on the icon', when: 'You point at the icon. The desktop draws the tooltip in its own style.', size: desk, hash: 'tip' },
        { id: 'Menu', title: 'Menu', when: 'You right-click the icon, or click it once on GNOME. The desktop draws the menu in its own style.', size: desk, hash: 'menu' },
        { id: 'None', title: 'No icon', when: 'The setting is off or your desktop has no tray, so closing the last window quits Dominus. The desktop draws the panel in its own style.', size: desk, hash: 'none' },
      ],
    },
    {
      id: 'icons', title: 'Icon art', about: 'Both icons come from the same gear as the one in the sidebar.',
      code: ['../gear.ts', '../../../theme/gear-art.ts', '../../../theme/dominus.svg'],
      boards: [
        { id: 'Art', title: 'Tray icon, four times as large', when: 'Dominus hands the desktop one picture of 56 by 56 pixels, and the desktop draws it at the size of its tray.', size: [320, 320], hash: 'large' },
        { id: 'App-Icon', title: 'App icon', when: 'The app launcher and the task bar show Dominus. The desktop draws the icon at the size it needs.', size: [320, 320], hash: 'app' },
      ],
    },
  ],
}
