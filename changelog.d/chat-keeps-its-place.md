### Fixed
- **An agent stays open when you send /clear.** Its chat turned into a closed past agent, though it was still running. Now the chat starts over where you are, in every window and on the Hub, and a shell beside it keeps running.
- **Other pages follow an agent through /clear.** The diagram or monitor agent you had open stays open, Approvals history still leads to its agent, and a new todo is filed in its folder.
- **What you type right after /clear stays.** The text and images in the box now go on with the agent.
- **Images wait with your unsent message.** Opening another agent or the terminal dropped the images you had attached and kept only the text. Both now stay in the chat's box.
- **A log watcher that dies while offline is reported.** If its session ended while the connection was down, it still looked like it was running. Now you get a note that it stopped.
- **A message the agent never read says so.** If an agent stopped while your message waited for its step to end, the chat kept saying it was waiting. Now it says it wasn't delivered, and you can put it back in the message box.
