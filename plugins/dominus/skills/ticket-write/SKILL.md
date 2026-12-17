---
name: ticket-write
description: >-
  Write a ticket draft for the desktop app's Tickets › Drafts, or revise one
  after the user's notes: a [repo] title, a user story, requirements and
  acceptance criteria, written for the engineer who'll build it, from the code
  it's about. Saves each version with the dominus MCP tools; the user files it.
  Use when a prompt starts with `/dominus:ticket-write write draft <id>` or
  `/dominus:ticket-write revise draft <id>`. Not for filing a ticket in the
  tracker, or for working one.
license: MIT
---

# Ticket write

Ported from jstack's `docify:ticket-write`. The rules for what a ticket says
are the same; where it goes is not: Dominus keeps it as a draft the user
reviews, edits, comments on and files themselves.

## In Dominus

The hub starts you with a facts block:

```
/dominus:ticket-write write draft d0mz3k1a2b3c4
Draft: d0mz3k1a2b3c4 (jira)
Board: TB board
Repo: ~/projects/payments
Asked: <what the user typed in Create ticket>
```

`Folder:` in place of `Repo:` means the hub doesn't know the repo: find the
one the ticket is about among the repos there. `revise` in place of `write`
means the draft exists and the user has sent notes.

Your session is read-only: you can't write the repo, so don't try. Never
write the ticket to a file, and never file it in the tracker, through any
MCP server or CLI: only the user files it, from the desktop app.

1. **Read the draft.** `get_ticket_draft` with the id gives its version, its
   title and body as they are now (the user may have edited them), its
   images, its fields and the user's notes.
2. **Read the fields.** `ticket_fields` gives the issue types, priorities,
   components and any required field the board's project has, with their
   ids. Pick the type that fits (a bug is a Bug, most else a Story or Task),
   and set every required field, so the draft files first time.
3. **Read the code** the ticket is about, so the requirements name real files,
   services and behaviour, and the scope is right. Read each image the prompt
   lists. Don't change anything.
4. **Write the draft** by the rules below. Put an image in the body with
   `[Image #n]` where it helps the reader; the rest are attached at the end.
5. **Save it** with `save_ticket_draft`: the id, the version you read, the
   title, the Markdown body, the fields by id, and `why`: a line or two to the
   user, such as what you assumed and any open question. On a revision, give
   `answering` with the ids of the notes it answers and `reply` saying what
   changed. A refusal for a stale version means the user changed the draft:
   read it again, keep their changes, and save on top.
6. **End your turn.** The answer to the save has `openNotes`: above 0, the
   user sent a note while you worked, so read the draft again and answer it.
   At 0 you're done: say so in a line and stop. Never wait, poll or schedule
   a check for notes. Dominus resumes this session with a `revise` prompt when
   the user sends one, even days later.

On `revise`, read the draft again, since the user may have changed it, and
answer every open note with one save. Read the fields or the code again only
for what the notes need. A note with `replyTo` is the user's reply in a
thread, to an earlier note or to your message on a version: read the whole
thread, and change only what the reply asks. If it needs no change, save the
same title and body with your answer in `reply`. The user can go back to an
earlier version and send a note from there: the title and body you read are
then that version, so revise them as they are and bring nothing back from
later versions. Stop when the draft is filed or gone.

The body is Markdown and is filed as Jira shows it: headings, bold, italics,
bullet and numbered lists, tables, inline code, code blocks and links. Keep to
those. A `- [ ]` checklist item shows in Jira as the text `[ ]`, which is how
acceptance criteria read on this board.

A ticket is a single, self-contained **unit of work** — small enough that an
engineer can hold it in their head. It might be one slice of a larger feature
or stand on its own. Tickets are consumed by software engineers, often
asynchronously — the person who reads it can't lean over and ask what you meant.
So a good ticket carries enough intent, context, and a clear definition of done
that an engineer can start without a meeting, while still leaving room for their
judgement on *how* to build it.

Right-size the ticket to the work. A small change gets a short ticket — don't
pad it to look thorough. Some work genuinely needs a long ticket, but that's the
exception, not the default: a wall of text is a cost to the reader, and the aim
is the least a competent engineer needs to do the job well.

Every ticket has the same three parts, in this order:

1. **User story** — who wants this, and why.
2. **Requirements** — what it takes to do it well.
3. **Acceptance criteria** — how we'll know it's done.

## The Template

```markdown
## User Story

As a <role>, I want <capability>, so that <benefit>.

## Requirements

- <what needs to be true; scope, constraints, technical context>
- <durable external links (designs, published specs) — no local files, no ticket keys>

## Acceptance Criteria

- [ ] <verifiable pass/fail condition>
- [ ] <verifiable pass/fail condition>

<!-- only for the occasional criterion that's really about behaviour, in place
     of a checkbox — use sparingly: -->
- **Given** <context>, **when** <action>, **then** <observable result>.
```

## The User Story

One sentence, at the very top:

> As a `<role>`, I want `<capability>`, so that `<benefit>`.

Each clause earns its place:

- **role** — *who* the work is for. A real user, an admin, an operator, a
  downstream service. Naming the role stops the ticket from drifting into
  "build this thing" with no one it serves.
- **capability** — *what* they want to be able to do. Describe the need, not
  the implementation.
- **benefit** — *why* it's worth doing. The ticket should deliver something meaningful,
  and the "so that" is where you say what. If you can't finish the sentence, question
  whether the ticket is worth its own slot.

Most work fits this form even when it isn't a shiny user feature. For a bug,
frame it around who's hurt and what should happen instead ("As a checkout user,
I want the total to include tax, so that I'm not overcharged"), and put the
observed-vs-expected detail and repro steps in the requirements.

## Requirements

The engineer builds this without you next to them, so write down what they'd
otherwise have to stop and ask. Give them what they need to build the right
thing — and no more:

- **Scope** — what the ticket covers. Note something as *not* included only when
  a reader would otherwise reasonably assume it is; don't catalogue everything
  the ticket isn't.
- **Constraints** — hard requirements the solution must satisfy (performance
  budgets, auth rules, data formats, backward compatibility).
- **Context** — the background an engineer needs: which system, why now, what's
  changed. Carry the facts they need into the ticket itself; link out only to
  something durable and reachable, like a design file or a published spec.
- **Dependencies** — anything that must land first, or that this blocks. These
  belong in the tracker's link fields rather than the body (see below), which
  a draft doesn't set, so name the dependency to the user in your message on
  the version instead of writing it down. If there's no real ticket to point
  at, leave the dependency out.

Say *what* must be true and *why*, plus any hard constraints — but stop short of
dictating *how*. Spelling out every implementation detail turns the ticket into
a contract and throws away the judgement of the person building it. Give enough
that they could size the work before starting; if they couldn't, it's either
under-specified or too big — add detail or split it. And if there's a genuine
open question or blocker that you can't resolve, surface it to the user in
your message on the version (`why`), where they read it beside the draft.
Don't paper over it, don't write it into the ticket, and don't silently spin
it off into another one.

The *how* you leave open is the code-level implementation — which classes,
functions, and data structures the engineer chooses. That's different from a
decision the user has **already made**. When the user hands you a specific
process, ordering, business rule, or gate — a fixed design — that decision *is*
a requirement: record it faithfully, in the detail they gave, and don't trim,
generalize, or drop parts of it for the sake of brevity. Preserving those
explicit rules is not the same as over-specifying; you're capturing a *what*
that's been settled, while still leaving the *how* of building it to the
engineer.

## Acceptance Criteria

The definition of done — the checks that confirm the work is complete. Each
criterion must be **observable and unambiguous**: someone other than the author
should be able to check it and get the same yes/no.

- **Default to a checklist** of pass/fail conditions. Clear, scannable, easy to
  tick off during review.
- **Use Given/When/Then** for the occasional criterion
  that's really about *behaviour* — *Given* some context, *When* an action
  happens, *Then* an observable consequence follows. Reach for it only when a
  plain checklist item can't capture what needs to happen; most criteria don't
  need it.

Cover the important edge cases and failure paths, not just the happy path — but
don't pad the list; keep it to what actually gates "done".

## The Self-Contained Bar

A ticket is read later, by someone who wasn't there, with two things in front of
them: the tracker and the repo. Anything outside those two is invisible to them,
and anything that can shift underneath them is worse than absent — it points
somewhere confidently wrong. Before handing a ticket off, strip:

- **Anything that lives outside the repo and the tracker** — a document on your
  disk, scratch notes, a local draft. The draft's own images are the
  exception: they are attached to the ticket when it's filed. The reader can't open it, however useful
  it was to you. Pull the facts the engineer actually needs into the
  requirements and let the ticket carry them itself. Naming files *in the repo*
  is fine; those travel with the code.
- **The conversation that produced it** — steering language, phrasing that
  answers something the user said, anything that treats this ticket as a reply.
  The engineer reading it was never in that conversation, so nothing should read
  as the second half of a dialogue. How the work was described to you is not
  ticket content.
- **Other tickets** — no tracker key anywhere in the body: not as context, not
  as a "see also", not as a dependency. A key in prose is a dead end the moment
  that ticket is closed, split, or superseded, and it makes this ticket
  unreadable without opening another. Express every relationship through the
  tracker's own link fields, where it stays live. If there's no real ticket to
  point at, leave the relationship out rather than writing a stand-in for one.
- **Names the thing doesn't own** — identifiers that come from where something
  sits in an order rather than belonging to it permanently: numbering that
  reflects what landed first, "step 2", a pointer to a position in a list. The
  test is whether something arriving later could reassign the name. If it could,
  the ticket will eventually point confidently at the wrong thing — so describe
  what the thing *is* instead, and the sentence survives.
- **Status** — anything true this week and wrong later: what the work is waiting
  on, who picked it up, where it sits in the process. The body is the one part
  of a ticket nobody goes back to refresh, so status belongs in the tracker's
  fields and comments, where it's expected to change. A standing constraint is
  not status — that's a requirement, and it stays.

## The INVEST bar

Before handing a ticket off, sanity-check it against INVEST:

- **I**ndependent — a self-contained unit of work; can be scheduled without
  being tangled behind other tickets where possible.
- **N**egotiable — captures intent, leaves the *how* open.
- **V**aluable — the "so that" is real and worth a slot.
- **E**stimable — an engineer could size it.
- **S**mall — doable in a sprint or a few days. If it's too big, split it
  **vertically** — a thin slice through every layer that still delivers value —
  never horizontally by layer (a "just the database" ticket delivers nothing on
  its own).
- **T**estable — the acceptance criteria make done verifiable.

## Title Convention

`[<repo_name>] <short description>` — e.g. `[payments-api] Add tax to checkout
total`. The repo name scopes the ticket at a glance; the description is a
concise imperative summary.

## Example

Title: `[ingest-api] De-duplicate and validate incoming vendor invoices`

```markdown
## User Story

As an accounts-payable clerk, I want incoming vendor invoices validated and
de-duplicated before they reach my queue, so that I never pay the same invoice
twice or chase malformed ones by hand.

## Requirements

- The pipeline runs in this fixed order (already decided — keep the order and
  every gate):
  1. Parse each invoice into a normalized record: vendor, invoice number,
     amount, and line items.
  2. Reject any record missing a vendor, invoice number, or amount, or where the
     line items don't sum to the amount.
  3. Reject any record whose (vendor, invoice number) has already been seen in
     the last 90 days.
  4. Write the survivors to the accounts-payable queue.
- Every rejected record goes to the dead-letter table tagged with the gate that
  failed — nothing is dropped silently.
- Must process a 500-invoice batch within 30 seconds.
- Consumes the normalized vendor feed and writes to the existing
  accounts-payable queue.

## Acceptance Criteria

- [ ] A valid, non-duplicate invoice reaches the accounts-payable queue with every field
      populated.
- [ ] An invoice missing a vendor, invoice number, or amount is rejected and
      written to the dead-letter table with the failing gate recorded.
- [ ] An invoice whose line items don't sum to its amount is rejected.
- [ ] A 500-invoice batch completes within 30 seconds.
- **Given** a (vendor, invoice number) already seen in the last 90 days,
  **when** another invoice with that same pair arrives, **then** it's rejected
  as a duplicate and the original stays in the queue.
```
