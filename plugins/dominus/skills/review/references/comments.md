# Comment cleanup

The code carries no comments. Only comments that tools act on stay:
shebangs, lint and type directives, and license headers. Never add a
comment, and never ask the author to add one: a reason the code needs
belongs in a name, a test, the commit message or the PR description.

| Comment the diff adds or changes | Do |
| --- | --- |
| A shebang, a lint or type directive, or a license header | Keep it |
| Restates the code (`// increment i`, `// call the API`) | Remove it |
| Narrates the change (`// added for the new flow`, `// now uses X instead of Y`) | Remove it |
| Names the ticket or PR (`// ENG-412`, `// per review`) | Remove it. Git keeps that |
| Says why | Remove it, and move the reason into a name, a test or the PR description when it matters |
| Commented-out code | Remove it |
| A TODO | Remove it, and ask about the work it names if it's still open |

Look only at comments in lines the diff adds or changes, and at existing
comments the diff makes wrong. Remove a comment the diff makes wrong rather
than rewrite it.

With `--fix`, apply it all as one commit after the other fixes. With
`--feedback`, write one [nit] comment per cluster, never one per line, and
leave it out when the PR has bigger problems.
