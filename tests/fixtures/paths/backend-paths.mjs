import contract from '../../../backend/core/contract.json' with { type: 'json' }
import { dir, file, socket } from '../../../backend/core/contract.ts'
import { imagesDir } from '../../../backend/core/images.ts'
import { logDir } from '../../../backend/core/log.ts'
import { CLAUDE_FILE, RUN, TABS_SOCKET } from '../../../backend/core/paths.ts'
import { STORE } from '../../../backend/services/workspace/todos/store.ts'
import { storePaths } from '../../../backend/settings/prefs.ts'
import { settingsFile } from '../../../backend/settings/settings.ts'
import { pick } from './pick.mjs'

console.log(JSON.stringify({
  dirs: pick(contract.dirs, dir),
  files: pick(contract.files, file),
  sockets: pick(contract.sockets, socket),
  users: { run: RUN, claude: CLAUDE_FILE, tabs: TABS_SOCKET, settings: settingsFile(), logs: logDir(), todos: STORE, images: imagesDir('todo'), recents: storePaths().recents },
}))
