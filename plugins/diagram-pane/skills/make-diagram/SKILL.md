---
name: make-diagram
description: >
  Explain something with a diagram shown in the Dominus app's Diagrams beside
  the chat: the picture goes there, the words stay in chat. Use whenever the
  user asks for a diagram, a picture, a visual, a flowchart, a sequence or state
  diagram, "draw this", "show me how this flows", "visualize this", or asks to
  have something explained visually. Draws a simple picture with Mermaid, and a
  complex or presentation-ready one in high-quality mode from a short outline.
license: MIT
---

# make-diagram: explain with a picture beside the chat

Two places, two jobs:

- **The Dominus app's Diagrams** holds the picture: one diagram per idea.
- **The chat** holds the words: a few short bullets that walk the picture.

The reader looks at Diagrams while reading the chat. Never paste the source
into chat, and never repeat in chat what the picture already shows.

## Steps

1. **Read enough to be right.** Every box and arrow comes from the code or
   the facts in front of you, never from a plausible guess.
2. **Pick the mode:**

   | The picture | Mode |
   |---|---|
   | A few boxes in a line, a short sequence between two or three actors, tables and their relations, a chart of numbers | Mermaid |
   | Branches, loops, more than about 6 boxes, or several actors | High quality |
   | Swimlanes, layers, a timeline, or a before and after, of any size | High quality |
   | The user asked for high quality, polished, or something to present | High quality |
   | The user asked for Mermaid | Mermaid |

3. **Draw it**, as the mode's section below says. Write the source in one pass.
   When the tool names a line or a syntax error, fix that and call again.
   Don't explain the error to the user.
4. **Write the chat part**: 2 to 5 bullets in the order the eye follows the
   diagram. Say what the picture can't: why, the surprise, the risk.

Several ideas get several diagrams, one call each. Diagrams keeps them all as
tabs for the user to page through.

If the tools aren't listed, tell the user the diagram-pane plugin isn't
loaded, and give Mermaid source in a ```mermaid fence instead. If a tool says it
can't draw because Dominus's Electron isn't installed, tell the user to run
Dominus's install.sh, and give the source it hands back in a fence.

## High-quality mode

Call `mcp__diagram-pane__show_layout` with a short `title` and an `outline`. It
places every box, arrow and label, so never plan positions. You decide only
what is in the picture and the words.

The first line names the layout:

| The picture is about | Layout |
|---|---|
| What talks to what, a pipeline, a flowchart | `map` |
| Modes and what moves between them | `states` |
| Calls going back and forth between parts, in order | `sequence` |
| Who does what in a process | `swimlanes` |
| What a system is made of, top to bottom | `layers` |
| What happens when: phases, a rollout, an incident | `timeline` |
| Two designs, or a before and after | `compare` |

Then one thing per line:

```
map
title: How an approval reaches you
subtitle: The one point of the picture, in a sentence.
[Agent]
run: Claude session | wants to push
[dominusd]
list!: Proposals | wait until you act
ok?: Approved?
[You]
app: Approvals | approve or reject
run -> list: POST /proposals
list => app: shows a row
app -> ok: your answer
ok --> run: no, with your note
dashed: when you say no
```

- **Box:** `id: Name | detail`. The detail is optional. `id?:` is a decision,
  drawn as a diamond. `id!:` is the one box the picture is about.
- **Arrow:** `a -> b: label`. `-->` is dashed, for answers, failures and
  fallbacks. `=>` is the highlighted path. `<->` points both ways. The label is
  optional.
- **Group:** `[Name]` above its boxes: a part of a `map`, an actor of
  `swimlanes`, a layer of `layers` from the top down. Five boxes
  in one at most, or the picture gets too wide to read. `states`, `sequence`
  and `timeline` take none.
- **Key:** `dashed: meaning`, `accent: meaning` and `plain: meaning`. Explain
  none, or every style the picture uses. So `title`, `subtitle`, `plain`,
  `dashed` and `accent` can't be a box's id.
- **`sequence`:** boxes are the actors, left to right, and arrows are the calls
  in order. `a -> a: label` is work inside one. `if it works`, `else it fails`
  and `loop for each tab` open a frame, and `end` closes it.
- **`timeline`:** no boxes. `- 14:02 | Name | detail` is an event (clock
  times and dates such as `2030-01-31` are drawn to scale), with `!` in
  place of `-` for the one that matters and `o` for one still to come. A bar
  between two events is `14:02 -> 14:41: label`, or `=>` to highlight it.
- **`compare`:** two groups, `[Before | one line on it]` and `[After | ...]`,
  each followed by its own boxes and arrows. Give a part the same id in both.
  What only one side has is marked, with its key, so use no `!` or `=>`.

Write for the reader: names of 1 to 3 words, details and labels under 25
characters. Engineers get real names, such as files and endpoints. Leaders get
the 5 to 8 parts that matter. Product and business get people and plain verbs,
with no code names. Put every step and branch of the facts in the picture, give
each decision all its ways out, and say a condition, such as "after 3 tries", on its arrow. When a `map` has an
order that isn't a straight line, number the labels: `1 POST /uploads`.

Only when no layout fits, such as a floor plan or a picture with its own
shapes, read `svg-kit.md` beside this file and place the SVG by hand with
`mcp__diagram-pane__show_svg`. That takes several times longer.

## Mermaid mode

Call `mcp__diagram-pane__show` with a short `title` and the `mermaid` source.

| The thing is about | Mermaid |
|---|---|
| Parts and how they connect, or a request moving through steps | `flowchart TD` |
| Two or three actors talking over time | `sequenceDiagram` |
| Something with a few modes or statuses | `stateDiagram-v2` |
| Tables, records, relationships | `erDiagram` |
| A number that changed | `xychart-beta` |

- **`flowchart TD`, not `LR`.** `LR` past about 5 nodes is too wide to read.
- **Short labels.** 1 to 4 words. Detail goes in chat.
- **Quote any label with spaces or punctuation:** `B["retry (2^n)"]`, not
  `B[retry (2^n)]`. Unquoted parentheses, colons and `>` break the parser.
- **No hard-coded colors.** Skip `style`, `classDef` and `%%{init}%%` color
  settings; Dominus themes every diagram.

## In both modes

- **Diagram the flow of data or control**, not the folder tree.
- **More than about 20 boxes is two diagrams.**
- **Mark changes in the label** when explaining a change: `*` new, `~`
  changed, `x` removed, and say the legend once in chat. `compare` marks them
  by itself.
- **Never draw ASCII art.** If no diagram fits, use a markdown table in chat.
