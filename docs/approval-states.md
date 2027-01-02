# Approval states

What a proposal can be and how it moves. The random orders of `npm run model` fail on a move that
isn't in this table, so change the table in the same commit as the behavior.

## States

| State | Stored as | Means |
|---|---|---|
| none | no record | not proposed yet |
| waiting | `pending` | waits for a yes |
| sending | any of the above plus `running` | approved, and being sent |
| failed | `failed` | nothing was sent, or the forge refused it |
| unsure | `failed` with `isCutOff` or `isForUser` | it may have been sent. Only the user can send it again |
| scheduled | `scheduled` | approved, and runs when it's due |
| handed | `handed` | approved, and the session does the rest |
| done | `done` | sent |
| rejected | `rejected` | turned down |
| gone | no record in Approvals | removed. One that was tried stays in History |

A later proposal of the same kind for the same place is also the user's while History says an earlier
one may have been sent.

## Moves

| From | Event | To |
|---|---|---|
| none | propose | waiting |
| waiting | approve | sending |
| failed | approve | sending |
| unsure | approve | sending |
| waiting | approve | handed |
| failed | approve | handed |
| unsure | approve | handed |
| scheduled | due | sending |
| sending | sent | done |
| sending | refused | failed |
| sending | refused | unsure |
| sending | unanswered | unsure |
| sending | later | scheduled |
| sending | restart | unsure |
| waiting | reject | rejected |
| scheduled | reject | rejected |
| waiting | replaced | gone |
| failed | replaced | gone |
| unsure | replaced | gone |
| scheduled | replaced | gone |
| handed | replaced | gone |
| waiting | dismiss | gone |
| failed | dismiss | gone |
| unsure | dismiss | gone |
| scheduled | dismiss | gone |
| handed | dismiss | gone |
| done | dismiss | gone |
| rejected | dismiss | gone |
| waiting | withdraw | gone |
| failed | withdraw | gone |
| unsure | withdraw | gone |
| scheduled | withdraw | gone |
| handed | withdraw | gone |
| waiting | session-closed | gone |
| failed | session-closed | gone |
| unsure | session-closed | gone |
| handed | session-closed | gone |
| waiting | pr-over | gone |
| failed | pr-over | gone |
| unsure | pr-over | gone |
| scheduled | pr-over | gone |
| handed | pr-over | gone |
| waiting | new-head | gone |
| failed | new-head | gone |
| unsure | new-head | gone |
| scheduled | new-head | gone |
| handed | told | gone |
| done | told | gone |
| rejected | told | gone |
| done | week | gone |
| rejected | week | gone |

- `restart` covers a crash, a stop and a reboot: approvals are kept in the state folder, so all three
  leave the same records.
- A closed session keeps a scheduled proposal, and a failed one that had been scheduled.
- A `failed` one whose target is outdated is kept only for History, and leaves Approvals.
- A new proposal and the removal of the ones it replaces are saved together. Only with files in
  place of the database can a crash between them leave both.
- `new-head` is for job proposals (retry, manual, deploy) of an older commit.
