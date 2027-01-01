### Fixed
- **Log tail's 1 min can be picked again.** Going back to it in the Hub made every later layout change fail to save.
- **Review-only rules start again.** A Jira column rule that still named an environment failed for every ticket once it only reviewed.
- **Todos you send to Claude aren't lost.** One goes on the list at once, and shows as failed with Try again if Claude never got it.
- **Filtering Settings keeps your environment.** Typing in the filter threw away one you hadn't saved, without asking.
- **The Hub shows the newest diagram.** It showed the last one of the first session, even when another drew later.
- **Opened check updates stay open.** In a monitor's Events, the list closed each time a check finished.
- **Handing off several todos skips the finished ones.** One you finish or remove while it waits its turn gets no agent, and an edit made by then counts.
