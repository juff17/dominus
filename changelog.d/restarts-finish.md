### Fixed
- **Updates wait for a push being sent.** Dominus was ended five seconds in, which could cut one off.
- **Restarting from the app's terminal works.** The app closed and never opened again.
- **Two updates no longer collide.** The second says that one is already running.
- **A daemon restart starts it again.** With the app closed, open sessions lost Dominus's tools.
- **Log in works in pop-out windows.** Nothing happened when you clicked it.
- **A popped-out Hub opens the right logs.** The main window now gets the service and line you clicked.
- **Escape cancels a list entry.** In Settings, it added what you had typed.
- **Dictation says when it's full.** After 15 minutes it stops and keeps your words, instead of dropping new ones.
