# Jira through the Atlassian MCP server

## The server

The Atlassian Rovo MCP server, at `https://mcp.atlassian.com/v2/mcp` over
HTTP, signed in with OAuth through `/mcp`:

```bash
claude mcp add --scope user --transport http atlassian https://mcp.atlassian.com/v2/mcp
```

Atlassian's Claude Code plugin (`/plugin install atlassian-mcp@anthropic-plugin-directory`)
installs the same server as `plugin:atlassian:atlassian`. Either one works.

The old `https://mcp.atlassian.com/v1/sse` endpoint is being retired. If the
user's server still points there (`claude mcp get <name>` shows the URL),
tell them to remove it and add the `/v2/mcp` one instead.

In a session the tools are named `mcp__<server>__<tool>`, where `<server>`
is whatever the user called it, usually `atlassian`, or
`plugin_atlassian_atlassian` for the plugin. Match on the part after the
last `__`.

## Reading the ticket

`getJiraIssue` takes a `cloudId` (pass the hand-off's `Site` URL) and
`issueIdOrKey`. It gives `summary`, `description`, `status` (its `name` and
`statusCategory.key`), `assignee.accountId`, `project.key`, `components`,
`labels` and `issuelinks`. `searchJiraIssuesUsingJql` finds a ticket the user
named in words, and `atlassianUserInfo` says who the signed-in user is.

`statusCategory.key` is one of:

| Key | Category |
|-----|----------|
| `new` | To do |
| `indeterminate` | In progress, in review, and other started states |
| `done` | Done. Step 1 asks before going on |

## Writing

The hub assigns and moves the ticket itself when it starts the worker, and
posts the comments the user approves. The ticket-guard hook denies every
move and comment in a ticket session, and any edit but the assignee. A
denial is the rule working: don't retry it or go around it. If the user
wants the ticket changed, they change it on the board or in the tracker.

## Links

A ticket's link is `https://<site>.atlassian.net/browse/<KEY>`. A key is the
project key, a dash and a number (`ENG-412`); the project key is the part
before the dash.
