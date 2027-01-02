import type { MenuItemConstructorOptions } from 'electron'

type Role = NonNullable<MenuItemConstructorOptions['role']>
const roles = (...all: Role[]): MenuItemConstructorOptions[] => all.map(role => ({ role }))

export const MENU: MenuItemConstructorOptions[] = [
  { label: 'File', submenu: roles('quit') },
  { role: 'editMenu' },
  { label: 'View', submenu: roles('toggleDevTools', 'resetZoom', 'zoomIn', 'zoomOut', 'togglefullscreen') },
  { label: 'Window', submenu: roles('minimize') },
]
