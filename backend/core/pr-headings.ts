export const PR_HEADINGS = [
  { name: 'Why', isRequired: true, holds: "the problem, and the ticket's link when there is one" },
  { name: 'What changed', isRequired: true, holds: 'what is different for a user or a caller, not a list of files' },
  { name: 'Tradeoffs', isRequired: false, holds: 'only an option you turned down that a reviewer would ask about' },
  { name: 'Blast radius', isRequired: true, holds: 'what else uses the changed code and could break, and why it doesn\'t; "Nothing outside this screen" is an answer' },
  { name: 'Verification', isRequired: true, holds: "what was reviewed and tested and how, then what wasn't, then each problem you found and left unfixed that isn't flagged with flag_review" },
] as const
