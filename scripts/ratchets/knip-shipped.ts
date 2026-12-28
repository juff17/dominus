import knip from '../../knip.json' with { type: 'json' }

const isShipped = (path: string): boolean => !/\.test\.|^(tests|scripts)\//.test(path)
const NOT_SHIPPED = ['!**/*.test.*', '!**/fixtures/**']

const shipped = <W extends { entry: string[]; project: string[] }>(w: W): W => ({
  ...w,
  entry: w.entry.filter(isShipped),
  project: [...w.project.filter(isShipped), ...NOT_SHIPPED],
})

export default {
  ...knip,
  ignoreExportsUsedInFile: true,
  workspaces: Object.fromEntries(Object.entries(knip.workspaces).map(([name, w]) => [name, shipped(w)])),
}
