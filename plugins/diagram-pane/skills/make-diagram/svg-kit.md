# Hand-placed SVG

For a picture that no layout of `mcp__diagram-pane__show_layout` fits. Try an
outline first: it is several times faster and places everything for you.

Here you place every shape yourself, and `mcp__diagram-pane__show_svg` renders
it and checks the layout.

## Work fast

The look and the grids below are fixed. You decide only:

1. The layout and the reader, from the two tables below.
2. Where each box goes: its group, row or step. Put boxes joined by an arrow
   in the same row where you can, so the arrow runs straight.
3. The words. Names of 1 to 3 words, details and arrow labels under 22
   characters.

Then write the SVG in one pass, taking every position from the formulas as
you write each element. Don't write out a plan or a table of coordinates
first, weigh other layouts, picture the result or recheck your sums. The
tool measures every label and box and lists what collides. Fix only what it
lists, by changing those coordinates, and call it again.

## Pick the layout

| The picture is about | Layout |
|---|---|
| What talks to what, where data goes, a pipeline | Columns |
| Modes and what moves between them | Columns, as a state machine |
| A request or job going back and forth between parts | Lanes |
| Who does what in a process, hand-offs between people and systems | Swimlanes |
| What a system is made of, from the user down to the machine | Layers |
| What happens when: phases, a rollout, an incident | Timeline |
| Two designs side by side, or a before and after | Compare |

## Fit the reader

Draw for engineers who know the code unless the request names someone else.

| Reader | Show | Leave out |
|---|---|---|
| Engineers in the team | real names: files, endpoints, commands, every hop | |
| Engineering leaders | the 5 to 8 parts that matter, the change or risk highlighted | file names, internal hops |
| Product and business | people and what they see, verbs on arrows ("asks", "approves") | code names, internals |
| People outside the team | plain words, a legend for every color or dash, 7 boxes at most | internal names, unless explained |

The subtitle states the one point in a sentence, in the reader's words. Less
context means fewer boxes, never smaller text.

## Look

| Part | Style |
|---|---|
| Background | a rect over the whole viewBox, fill `#151517` |
| Panel (group, lane, band) | fill `#1e1e21`, stroke `#2b2b2f`, rx 14 (12 for lanes and bands) |
| Box | fill `#27272b`, stroke `#38383d`, rx 10 |
| The one box or arrow the picture is about | stroke `#7fb0f5` (its arrowhead and label too) |
| Title | DejaVu Sans 18, weight 600, `#f3f3f5`, at 40,40 |
| Subtitle | DejaVu Sans 12.5, `#a6a6af`, at 40,62 |
| Group, lane or band name | DejaVu Sans 12, weight 600, `#8d8d96` |
| Box name | DejaVu Sans 14, weight 600, `#f3f3f5` |
| Box detail | JetBrains Mono 11.5, `#a6a6af` |
| Arrow | stroke `#8d8d96`, width 1.4, no fill, `marker-end` |
| Arrow label | JetBrains Mono 11, `#a6a6af`, about 7 wide a character |
| Removed or planned | dasharray 5 4, stroke `#4b4b52`, its text `#8d8d96` |

Use attributes on each element or on a `<g>`. No `<style>`, `<script>`,
`<foreignObject>` or outside images. Draw panels, then boxes, then arrows,
then labels. A label that has to cross a line gets a rect behind it in
`#151517`, 4 wider than the text on each side, from 11 above its baseline to
2 below, drawn after the line.

A legend, only where a color or dash needs explaining: a 24-long line
sample at (40, H - 22) and its meaning in arrow-label style at (72, H - 18),
with 32 added to the height.

## Columns: system maps, pipelines, state machines

Groups are columns. R is the most boxes in any column.

- Panel of column c: x = X(c), y = PY, 220 wide, 40 + 88R tall. X(0) = 24
  and X(c+1) = X(c) + 220 + G(c).
- G(c), the gutter after column c, is 7L + 40 + 12B and at least 112. L is
  the longest label of an arrow crossing it, in characters, and B the number
  of bent arrows crossing it.
- PY is 88, plus 22 for each arrow routed over the top.
- Group name at (X(c) + 16, PY + 26).
- Box in row r: x = X(c) + 16, y = PY + 44 + 88r, 188 by 60. Name at
  (x + 14, y + 25), detail at (x + 14, y + 44).
- viewBox width X(last) + 244, height PY + 72 + 88R.

Rows at PY 88 sit at y = 132, 220, 308, 396. With one arrow over the top,
PY is 110 and rows sit at y = 154, 242, 330, 418.

Arrows between neighbouring columns leave a box's right edge (x + 188) and
end 2 short of the next box's left edge. They leave and enter at the box's
middle, y + 30. A side with two arrows uses y + 18 and y + 42.

- Same height: `M x1 y H x2`. A straight arrow enters at the height it
  left. Label centred over the gutter at y - 8, text-anchor middle.
- Different heights: `M x1 y1 H xb V y2 H x2`, with xb = x2 - 28 - 12k for
  the k-th bent arrow in that gutter. Label at (X(c) + 228, y1 - 8).
- Down to the next row in the same column: `M (x + 94) (y + 60) V (y + 86)`,
  label at (x + 102, y + 78).
- Skipping a column: up from the box's top at x + 150 to y = 92 + 22k above
  the panels, across, and down into the target's top at x + 150, ending 2
  short. Label centred above the top line at y - 6.
- Right to left between neighbours: leave the left edge (x) and end 2 short
  of the right edge of the box in column c (X(c) + 204). Bent, xb = x2 + 28 +
  12k. Label at (X(c + 1) - 8, y1 - 8) with text-anchor end.
- Both ways between two boxes in one row: two straight arrows, forward at
  y + 18 and back at y + 42, each labelled over its own line.

A state machine has no groups: leave out the panels and group names, and
keep the columns. Column c holds the states c steps from the first. A state
that returns to an earlier one goes in the next column, in a free row, never
below it in the same column.

## Lanes: sequences

Each participant is a lane. N participants, K messages.

- Lane i at x = 120 + iS. S is 7L + 48 and at least 180, L the longest
  message label.
- Header box centred on the lane: x - 80, y 88, 160 by 44, name at (x, 115)
  with text-anchor middle.
- Lifeline from y 132 to the bottom, stroke `#38383d`, dasharray 3 4.
- Message k at y = 168 + 40k: `M x_from y H x_to`, ending 2 short. Label
  centred at y - 7. Replies are dashed, dasharray 5 4. A message to itself is
  `M x y h 32 v 18 h -30` with its label at (x + 40, y + 13). In the last
  lane it loops left, `M x y h -32 v 18 h 30`, label text-anchor end at
  (x - 40, y + 13).
- A label over a lifeline gets the `#151517` rect behind it.
- A branch or loop ("if it fails", "for each tab") is a panel behind the
  messages it covers, drawn before the lifelines: x 24, W - 48 wide, from 34
  above its first message to 14 below its last, rx 12. Its condition at
  (40, top + 20), group-name style. Skip one message row (40) before and
  after it, so its edges stay clear of labels.
- viewBox width 240 + (N - 1)S, height 192 + 40K.

## Swimlanes: who does what

Each actor (a person, a team, a system) is a lane across the page, in the
order the work first reaches them. The steps run left to right in columns,
so no arrow runs backwards. A step handed to another lane goes in the same
column, straight below or above, when that place is free, which keeps the
picture from growing wide. Work that comes back is a new step further right
("fixes it, again").

- S = 188 + 7L + 40, at least 236, L the longest arrow label (most
  swimlane arrows need none: the steps say it).
- Lane i: panel x 24, y = 88 + 100i, W - 48 wide, 88 tall. Actor name at
  (40, lane y + 48), at most 14 characters.
- Step in column j: box x = 168 + jS, y = lane y + 14, 188 by 60, in its
  actor's lane.
- Next step in the same column: `M (x + 94) (y + 60) V (next y - 2)` from
  the box's bottom middle (or its top middle, going up), label at
  (x + 102, y + 80).
- Next step in the same lane: `M (x + 188) (lane y + 44) H (next x - 2)`,
  label centred over the gap at lane y + 36.
- Next step in another lane and a later column: `M (x + 188) (lane y + 44)
  H (next x - 24) V (next lane y + 44) H (next x - 2)`. Label at
  (x + 196, lane y + 36).
- A decision is a diamond on the step's footprint: points (x + 94, y),
  (x + 188, y + 30), (x + 94, y + 60), (x, y + 30), the question centred at
  (x + 94, y + 35) in 13. "yes" leaves the right point as usual. "no" leaves
  the bottom point: `M (x + 94) (y + 60) V (target lane y + 44) H (target x
  - 2)`, label "no" at (x + 102, y + 70), into a later step in a lower lane.
- viewBox width 396 + (columns - 1)S, height 108 + 100 × lanes.

## Layers: what a system is made of

One band per layer, from what the user touches at the top to the machine at
the bottom. The order of the bands says most of it: draw arrows only for the
path the picture is about.

- Band i: panel x 24, y = 88 + 112i, W - 48 wide, 88 tall. Band name at
  (40, band y + 48), at most 14 characters.
- Box j: x = 168 + 204j, y = band y + 14, 188 by 60. A box that serves k
  columns of the band below is 188 + 204(k - 1) wide.
- Down to the band below, boxes in the same column: `M (x + 94) (y + 60)
  V (y + 110)`, label at (x + 102, y + 90).
- A call that skips a band: from the box's right edge at y + 30, right to
  W - 40, down, and left into the target's right edge, ending 2 short.
- viewBox width 192 + 204 × (most boxes in a band), height 88 + 112 × bands.

## Timeline: what happens when

Events stand on one axis, left to right, 220 apart.

- Axis at A = 172: a line from (60, A) to (W - 60, A), stroke `#38383d`,
  width 2.
- Event k at x = 120 + 220k: a circle r 7 at (x, A). Done: fill `#8d8d96`.
  To come: fill `#151517`, stroke `#8d8d96`, width 2. The one that matters:
  fill `#7fb0f5`.
- Name centred at (x, A - 40), box-name style, at most 20 characters. Date
  centred at (x, A - 20), detail style.
- Up to two lines of detail centred at (x, A + 32) and (x, A + 50), DejaVu
  Sans 12, `#a6a6af`, at most 26 characters each.
- Work that spans events: a bar in rows under the details, from event a's x
  to event b's x, at y = A + 76 + 32r, 22 tall, rx 11, box style, its label
  at (x_a + 12, y + 15) in arrow-label style.
- viewBox width 240 + 220 × (events - 1), height A + 72, plus 32 for each
  row of bars.

## Compare: two designs, before and after

Two panels side by side, the same parts at the same places in each, so the
eye finds the difference.

- Inside a panel, boxes stand on a grid: box at (px + 16 + 204c, 132 + 88r),
  188 by 60. Arrows between neighbours as in Columns, gutters 16 wide unless
  labelled (then the Columns gutter rule).
- Panel p: x = px, y 88, as wide as its grid plus 32, 40 + 88 × rows tall.
  Its title at (px + 16, 114), box-name style ("Before", "After", or each
  option's name). The second panel starts 32 after the first ends.
- What differs carries the accent: an added box or arrow in `#7fb0f5`, a
  removed one in the removed style.
- Under each panel, one line on what changed, arrow-label style, at
  (px + 16, panel bottom + 24).
- viewBox width: the second panel's right edge + 24. Height: 88 + the panel
  height + 56.

## Example

Three columns, two rows, no arrows over the top, so PY = 88. Gutters are
7 × 15 + 40 + 12 = 157 and 7 × 11 + 40 + 12 = 129.

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 994 336" width="994" height="336">
  <defs>
    <marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#8d8d96"/></marker>
    <marker id="hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="#7fb0f5"/></marker>
  </defs>
  <rect width="994" height="336" fill="#151517"/>
  <text x="40" y="40" font-family="DejaVu Sans, sans-serif" font-size="18" font-weight="600" fill="#f3f3f5">How an approval reaches you</text>
  <text x="40" y="62" font-family="DejaVu Sans, sans-serif" font-size="12.5" fill="#a6a6af">Nothing leaves the machine until you approve it in the desktop app.</text>

  <g fill="#1e1e21" stroke="#2b2b2f">
    <rect x="24" y="88" width="220" height="216" rx="14"/>
    <rect x="401" y="88" width="220" height="216" rx="14"/>
    <rect x="750" y="88" width="220" height="216" rx="14"/>
  </g>
  <g font-family="DejaVu Sans, sans-serif" font-size="12" font-weight="600" fill="#8d8d96">
    <text x="40" y="114">Agent</text>
    <text x="417" y="114">dominusd</text>
    <text x="766" y="114">You</text>
  </g>

  <g fill="#27272b" stroke="#38383d">
    <rect x="40" y="132" width="188" height="60" rx="10"/>
    <rect x="40" y="220" width="188" height="60" rx="10"/>
    <rect x="417" y="132" width="188" height="60" rx="10" stroke="#7fb0f5"/>
    <rect x="766" y="132" width="188" height="60" rx="10"/>
    <rect x="766" y="220" width="188" height="60" rx="10"/>
  </g>
  <g font-family="DejaVu Sans, sans-serif" font-size="14" font-weight="600" fill="#f3f3f5">
    <text x="54" y="157">Claude session</text>
    <text x="54" y="245">approval.py</text>
    <text x="431" y="157">Proposals</text>
    <text x="780" y="157">Approvals</text>
    <text x="780" y="245">Changes</text>
  </g>
  <g font-family="JetBrains Mono, monospace" font-size="11.5" fill="#a6a6af">
    <text x="54" y="176">wants to push</text>
    <text x="54" y="264">writes a proposal</text>
    <text x="431" y="176">pending until you act</text>
    <text x="780" y="176">Approve or Reject</text>
    <text x="780" y="264">reads the full diff</text>
  </g>

  <g fill="none" stroke="#8d8d96" stroke-width="1.4" marker-end="url(#a)">
    <path d="M134 192V218"/>
    <path d="M228 250H389V162H415"/>
    <path d="M605 174H738V250H764"/>
  </g>
  <path d="M605 150H764" fill="none" stroke="#7fb0f5" stroke-width="1.6" marker-end="url(#hi)"/>
  <g font-family="JetBrains Mono, monospace" font-size="11" fill="#a6a6af">
    <text x="142" y="210">runs</text>
    <text x="252" y="242">POST /proposals</text>
    <text x="629" y="166">lists it</text>
    <text x="685" y="142" text-anchor="middle" fill="#7fb0f5">shows a row</text>
  </g>
</svg>
```

## Send it

Call `mcp__diagram-pane__show_svg` with a short `title` and the `svg`.

- Layout problems come back with the label or box and where it sits, in
  viewBox units. Move what they name and call again. Pass `force: true` only
  when an overlap is meant.
- An error means the SVG didn't parse or broke a rule above. Fix it and call
  again.
