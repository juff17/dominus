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
