### Improved
- **Settled approvals no longer slow Dominus down.** It read every approval of the last seven days each time something changed, and every two seconds for each monitor. It now asks its database for the open ones, or for those of one PR.
