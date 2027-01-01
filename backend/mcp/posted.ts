import { PR_HEADINGS } from '../core/pr-headings.ts'

export const WHEN_VIDEO = "Screenshots are the default: give a video only for what a before and an after screenshot can't show, such as motion or a bug that shows only while something happens. Many steps alone need a screenshot each, not a video"

export const POSTED_IMAGES = {
  type: 'array',
  items: { type: 'string' },
  description:
    `Absolute paths of screenshots and videos (MP4 or WebM, named .mp4 or .webm), in order, each under ~/.local/state/agent-hub/runs/ or it is refused. ${WHEN_VIDEO}. The user sees them in Approvals, and approving uploads them and shows them in the comment: place one in the body as ![caption](file name), and the rest go at its end. On GitHub this needs write access to the repo and files up to 10 MB. Without that access, or on GitHub Enterprise Server, only the user sees them, and a body that places one is refused: leave them out of it`,
}
export const POSTED_FILES = {
  type: 'array',
  items: { type: 'string' },
  description: 'GitLab only, because GitHub takes only pictures and videos: absolute paths of other files to attach, such as a log, each under ~/.local/state/agent-hub/runs/ and up to 20 MB, with no secrets in them. Link one in the body as [words](file name), and the rest are linked at its end. A comment with a file always waits for the user',
}

const SHOTS = `Absolute paths of screenshots and videos (MP4 or WebM, named .mp4 or .webm) that show what changed, before and after in pairs, each under ~/.local/state/agent-hub/runs/ or it is refused. ${WHEN_VIDEO}. The user sees them in Approvals beside the diff and can leave them out. Needed when the repo's package.json lists the changed files under dominus.shots. On GitHub they need write access to the repo and are up to 10 MB each; without that access, or on GitHub Enterprise Server, only the user sees them`
export const OPEN_IMAGES = `${SHOTS}, and a body that places one is refused. Approving uploads them into the description: place each in the body as ![caption](file name), saying which is before and which is after, and the rest go at its end. Never push them to the repo`
export const PUSH_IMAGES = `${SHOTS}. Approving posts them in one comment on the PR, each under its file name, so name them for what they show. A push that runs without the user's own approval posts none. Never push them to the repo`

const HEADINGS = PR_HEADINGS.map(h => `\`## ${h.name}\` (${h.holds})`).join(', ')
const OPTIONAL = PR_HEADINGS.filter(h => !h.isRequired).map(h => h.name).join(' and ')

export const PUSH_BODY = "The PR's whole new description, in Markdown. Give it whenever these commits make the description on the PR wrong or incomplete, such as a change the user asked for after it was opened. Someone may have edited it on the PR, so read it again right before you propose (gh pr view or glab mr view), and edit that text: keep its headings, its pictures and what others wrote, and describe the PR as it is now, not what changed since. It replaces the one on the PR, and the push fails if someone edits that between your proposal and its approval. Leave it out when the description still holds, as after most rebases and CI fixes"

export const PR_BODY = `The body opens with one sentence that gives the result, above the first heading. Then it follows the repo's PR template when it has one. Otherwise it uses these headings in this order, under 40 lines, short enough to read in a minute: ${HEADINGS}. Leave out ${OPTIONAL} when it's empty, never the others: a body that lacks one is refused.`
