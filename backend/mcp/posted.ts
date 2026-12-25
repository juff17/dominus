export const POSTED_IMAGES = {
  type: 'array',
  items: { type: 'string' },
  description:
    'Absolute paths of screenshots, in order, each under ~/.local/state/agent-hub/runs/ or it is refused. The user sees them in Approvals, and approving uploads them and shows them in the comment: place one in the body as ![caption](file name), and the rest go at its end. On GitHub this needs write access to the repo and pictures up to 10 MB. Without that access, or on GitHub Enterprise Server, only the user sees them, and a body that places one is refused: leave them out of it',
}
export const POSTED_FILES = {
  type: 'array',
  items: { type: 'string' },
  description: 'GitLab only, because GitHub takes only pictures: absolute paths of other files to attach, such as a log, each under ~/.local/state/agent-hub/runs/ and up to 20 MB, with no secrets in them. Link one in the body as [words](file name), and the rest are linked at its end. A comment with a file always waits for the user',
}

export const PR_BODY =
  "The body follows the repo's PR template when it has one. Otherwise it uses these headings in this order, under 40 lines, short enough to read in a minute: `## Why` (the problem, and the ticket's link when there is one), `## What changed` (what is different for a user or a caller, not a list of files), `## Tradeoffs` (only an option you turned down that a reviewer would ask about), `## Blast radius` (what else uses the changed code and could break, and why it doesn't; \"Nothing outside this screen\" is an answer), `## Verification` (what was reviewed and tested and how, then what wasn't, then each problem you found and left unfixed that isn't flagged with flag_review). Leave out Tradeoffs when it's empty, never the others."
