#!/usr/bin/env python3
"""Approvals for ticket-work: a comment the user asked for goes to the ticket
only once they approve it in the Alt+A popup or the Agents tray, edited or as
it is. It always asks.

  approval.py propose jira <ticket-url> --session S --body TEXT [--image FILE]...
  approval.py approve <id> [--body-file FILE]
  approval.py reject <id>
  approval.py dismiss <id>
  approval.py list

Approving posts it: the hub posts the approved text itself, with the Jira
token in .env (agent_hub.jira), so what goes up is exactly what was
approved. The worker never posts to the ticket; ticket-guard denies it the
comment tools. The store, the locking and the command line are
agent_hub.approvals', shared with the other skills' approval.py.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "lib" / "py"))
from agent_hub import approvals, jira

KINDS = ("jira",)


def propose(args):
    approvals.submit(jira.proposal(args, Path(__file__).resolve()))
    return 0


def approve(pid, body=None):
    return approvals.approve(pid, jira.posted, body=body, editable=KINDS)


def main(argv=None):
    return approvals.cli(argv, __doc__, KINDS, jira.proposal_args, propose, lambda pid, body, args: approve(pid, body))


if __name__ == "__main__":
    sys.exit(main())
