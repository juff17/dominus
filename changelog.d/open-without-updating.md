- `dominus` opens the app on the version you have and never installs an update by itself. The notice
  in the corner says when a release is out, and its Update button or `dominus update` installs it.
- Updating Dominus updates its Claude Code plugins again. Agents started by Dominus made Claude Code
  read the plugins from the version they started on, so `claude plugin update` called the old version
  the latest. If the app says the plugin is behind after this update, run the command it shows once.
