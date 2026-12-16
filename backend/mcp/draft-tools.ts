import { type Args, POLL_MS, type Tool, type ToolContext, type ToolResult, WAIT_MOST_S, apiTool, enc, obj, pretty, prop, reply, some } from './tool-kit.ts'

const OPS = {
  getTicketFields: { id: 'getTicketFields', method: 'GET', path: '/v1/tickets/fields' },
  getTicketDraft: { id: 'getTicketDraft', method: 'GET', path: '/v1/tickets/drafts/{draftId}' },
  saveTicketDraft: { id: 'saveTicketDraft', method: 'POST', path: '/v1/tickets/drafts/{draftId}/versions' },
}

const DRAFT = prop('The draft id, as your prompt gives it', { pattern: '^d[a-z0-9]{6,24}$' })

const REPLIES = 'A note with replyTo carries on the thread of that note, or of your message on that version (v2 is version 2): read the whole thread and change only what the reply asks. If it needs no change, save the same title and body with your answer in reply, and no new version is made. The user can go back to an earlier version and send a note from there: the title and body you read are then that version, so revise them as they are and bring nothing back from later versions.'

type DraftSeen = { state?: string; notes?: { answered?: unknown }[] }

async function waitForNote(args: Args, cx: ToolContext): Promise<ToolResult> {
  const id = String(args.id)
  const most = Math.min(WAIT_MOST_S, Math.max(1, Number(args.timeoutSeconds ?? WAIT_MOST_S))) * 1000
  const end = cx.now() + most
  const path = `/v1/tickets/drafts/${enc(id)}`
  for (;;) {
    const r = await cx.api.call('GET', path)
    if (r.status === 404) return { text: `Draft ${id} is gone: the user discarded it. Stop.` }
    if (r.status !== 200) return reply(r, OPS.getTicketDraft)
    const d = r.body as DraftSeen
    if (d.state === 'filed') return { text: `Draft ${id} is filed, so your work on it is done. Stop.` }
    const open = (d.notes ?? []).filter(n => !n.answered).length
    if (open) return { text: `${open} open note${open === 1 ? '' : 's'} from the user. Revise the draft, save it with answering, then wait again. ${REPLIES}\n${pretty(r.body)}` }
    if (cx.now() + POLL_MS > end) return { text: `No note after ${Math.round(most / 1000)} s. Wait again unless the draft is filed or gone.` }
    await cx.sleep(POLL_MS)
  }
}

export const DRAFT_TOOLS: readonly Tool[] = [
  apiTool(
    'get_ticket_draft',
    'Your ticket draft as it is now: its title and Markdown body (with any edit the user made), its version, fields, images, and the notes the user sent, answered or not. ' + REPLIES,
    obj({ id: DRAFT }, ['id']),
    OPS.getTicketDraft,
    a => ({ path: `/v1/tickets/drafts/${enc(String(a.id))}` }),
  ),
  apiTool(
    'save_ticket_draft',
    "Save the next version of your ticket draft, for the user to review in Tickets › Drafts. version is the one you read: if the user changed it since, this is refused, so read it again and keep their changes. It never files the ticket: only the user does.",
    obj(
      {
        id: DRAFT,
        version: { type: 'integer', minimum: 0, description: 'The version you read (0 before the first)' },
        title: prop('The ticket title, such as [repo] Summary', { minLength: 1, maxLength: 255 }),
        body: prop('The ticket body in Markdown: headings, lists, tables, code, links. [Image #n] places the nth image'),
        fields: {
          type: 'object',
          additionalProperties: false,
          description: 'Tracker fields, by the ids ticket_fields gives',
          properties: {
            type: prop('Issue type id'),
            priority: prop('Priority id'),
            components: { type: 'array', items: { type: 'string' }, description: 'Component ids' },
            labels: { type: 'array', items: { type: 'string' }, description: 'Labels, no spaces' },
            sprint: prop('A sprint id, or backlog; leave it out for the active sprint'),
            custom: { type: 'object', additionalProperties: { type: 'string' }, description: "A value for each field that has a kind, by the field's id, always as a string. team: an id from ticket_fields' teams. ownTeam and choice: an id from its options. text and number: as is. date: 2027-01-15. datetime: 2027-01-15T09:30. words: separated by spaces. person: an email or full name, with commas between several if multi. issue: a ticket key. Leave out one that defaults already fills, unless the user names another value; none clears a team, ownTeam or choice" },
          },
        },
        answering: { type: 'array', items: { type: 'string' }, description: 'The ids of the notes this version answers' },
        reply: prop('For answering: one or two lines to the user about what you changed, or your answer if nothing needed changing'),
        why: prop('A few words for the versions list, such as "first draft" or "split requirement 2"'),
      },
      ['id', 'version', 'title', 'body'],
    ),
    OPS.saveTicketDraft,
    a => ({ path: `/v1/tickets/drafts/${enc(String(a.id))}/versions`, body: some(a, ['version', 'title', 'body', 'fields', 'answering', 'reply', 'why']) }),
  ),
  apiTool(
    'ticket_fields',
    "What a ticket on the user's board can be: the project, its issue types with the priority, component and label fields and any other required one, each with its kind and the values the tracker allows, the board's sprints, the teams for a field of kind team, and defaults: the values the user's settings fill in. Fill the draft's fields from it so it files first time.",
    obj({ fresh: { type: 'boolean', description: 'Read it from the tracker again (it is kept 15 minutes)' }, all: { type: 'boolean', description: 'List the optional fields too, for one the user names or the tracker refused the ticket over' } }),
    OPS.getTicketFields,
    a => {
      const query = ['fresh', 'all'].filter(k => a[k]).map(k => `${k}=true`).join('&')
      return { path: `/v1/tickets/fields${query ? `?${query}` : ''}` }
    },
  ),
  {
    name: 'wait_for_draft_note',
    description: `Wait for the user's next note on your ticket draft, up to ${WAIT_MOST_S} s. Says when one comes (with the draft whole), or when the draft is filed or discarded and you should stop.`,
    inputSchema: obj({ id: DRAFT, timeoutSeconds: { type: 'integer', minimum: 1, maximum: WAIT_MOST_S, description: `How long to wait at most (default ${WAIT_MOST_S})` } }, ['id']),
    isReadOnly: true,
    op: OPS.getTicketDraft,
    run: waitForNote,
  },
]
