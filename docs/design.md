# The desktop app's look

How the design fits together, and where to change it. Nothing about the look is typed by hand in a screen: the checks fail on a raw color, size or corner, a button, tab bar or list row built by hand, and a style nothing uses.

## Where things are

| To change | Edit |
|---|---|
| Colors, text sizes, corners, shadows, control heights | `theme/app.json`, then run `node theme/build.mjs` |
| The app and tray icon | `icon` in `theme/app.json`, then run `node theme/build.mjs` |
| Fonts | `styles/fonts.css`, which imports them from npm. See [Fonts](#fonts) |
| Buttons | `button.tsx` for what there is, `.b` in `styles/parts.css` for how it looks |
| Icons and state marks | `icons.tsx`: `ICON` for drawings, `ART` for the marks a state has |
| What a state is called, its mark and its color | `STATE` in `states.ts` |
| Badges, counts, tags, banners, dialogs, tab bars, list rows | `parts.tsx`, styled in `styles/parts.css` |
| The window: title bar, page tools, sidebar, sheet | `screens/titlebar.tsx`, `pagetools.tsx`, `screens/nav.tsx`, `screens/queue.tsx`, styled in `styles/shell.css` and `styles/sidebar.css` |
| One screen | its file in `styles/`, for layout only |

Paths are inside `desktop/src/renderer`. `styles/index.css` lists the files in the order they apply.

## Rules

- **Surfaces, darkest first:** `--window` behind everything and in wells, such as lanes and terminals, `--bg` for the sheet, `--float` for drawers and dialogs, `--card` for cards and menus.
- **Controls follow their surface.** Buttons and fields use `--control` and `--control-hover`. A surface lighter than the sheet sets both one step lighter, in the list in `styles/base.css`. Add a new surface there, and never recolor a button inside it.
- **Scrollbars:** `styles/base.css` draws them all, thin and shown on hover. A list under a heading scrolls by itself, so its scrollbar starts below the heading. To show one all the time, set `--thumb` on the list.
- **Every scroll area moves on the GPU,** whatever its background, through one switch in `desktop/src/main/main.ts`. The cost is that text in a list with no solid background loses subpixel smoothing on screens that use it. A new list needs nothing of its own. Don't blur what is behind a dialog: the blur is drawn again on every frame that scrolls.
- **White is for the main action**, one per place: `kind="main"`. Every other button is grey, and color goes in its icon. Red fills a button only in the question that confirms.
- **Links are `--link`,** a soft blue with a faint underline: `.text-link`, `.quiet-link` and links in Markdown.
- **A card that must stand off its column is `card lifted`,** a step above other cards. Tickets use it, on the board, in the Hub and in a ticket's side column, which is `--aside`.
- **A ticket is drawn from `ticket-marks.tsx`:** `TicketKey`, `TypeIcon`, `JiraIcon` and `Epic`. The icons are the tracker's own, and the word stands in when one won't load. An epic is a `Chip` in a color from `epicColors`.
- **A state is a `Badge`** with its mark and word. Color never says something alone.
- **The working ring turns** wherever something runs right now. That includes headings, counts and the page behind a dialog. It holds still only on a count of 0, in the event history, which tells what happened before, and when the system asks for less motion. On a count that can be 0, pass `isStill` to `Badge`, so an app at rest draws nothing.
- **Words shimmer while they say what an agent is doing now:** a light runs along them, left to right. A `Badge` with the working ring does it by itself. Words beside a ring of their own go in `StateWords` with the class `flows` inside a line of text, and a line that holds its marks as text goes in `MarkedState`, and other lines take `shimmer`. Use it on grey or colored text, since the light is `--fg`. It holds still wherever the ring does.
- **A quick read shows nothing.** Where a page opens onto something that usually arrives at once, give its loading line `late`, or `isLate` on `Empty`: it appears only after a second, so the text doesn't flash. A chat waits five seconds, and so does its "Nothing said yet."
- **What must stay in sight while a chat goes on** goes on the strip above its message box, `strip.tsx`: one line when closed, five rows of each list when open, and gone when nothing is left to do.
- **Color text and icons with a tone:** `Ink`, `Dot` and `Icon` take `tone`. Pass `color` only for a grey that no tone stands for.
- **Views of one page are `Tabs`.** The arrow keys, Home and End move between tabs, and Enter or Space opens one. Pass `onClose` for tabs the user can close, as in the terminal panel. Tabs that can grow without end stay on one line: `fitTabs` picks the ones that show, and a list button holds them all.
- **A box to write to an agent in is `PromptBox`,** with the mic, the sound wave and the thumbnails built in. Pass `pictures` where images reach the agent, `send` for a round Send inside the box, or leave `send` out when the dialog has its own button.
- **Text on hover is `title`.** `Tips` in `tips.tsx` shows every one in the app's own look, once the pointer or the keyboard has stayed on it for 1.5 seconds, so a screen never draws its own.
- **A list to pick from is made of `Row`**, or `RowBox` when a row holds buttons of its own. `isMenu` is for a row that names a page or a group of settings.
- **A page's tools go in the title bar** through `PageTools`. A window of its own shows them under its bar.
- **Lists that can grow scroll** under a heading that stays. The sidebar shows five agents that need you, then the rest on request.
- **A new page shows in the sidebar by itself**, unless `OFF_BY_DEFAULT` in `navpages.ts` lists it. Pages that don’t show wait under More pages. Only the pages the user added or removed are saved, so a changed default reaches everyone who left that page alone.

## Fonts

The app ships Noto Sans and JetBrains Mono, each with its license, so it looks the same on every computer. They come from the npm packages `@fontsource/noto-sans` and `@fontsource/jetbrains-mono`, which split each weight into a file per script. `build.mjs` copies them into `dist/fonts`. Symbols the packages lack, such as `✓` in a terminal, come from the computer's fonts.

- **Three weights:** 400, 500 and 600. Bolder text is drawn in 600, and italics are the upright letters slanted.
- **Nothing is drawn before they load.** `loadFonts` in `fonts.ts` waits for all of them, so text never changes width and the terminal measures the right cells.
- **A diagram carries its own copy.** It shows as a picture, which can't use the page's fonts, so `withFont` puts JetBrains Mono's Latin letters inside it.

## Small windows

The main window goes down to 960 × 540, a quarter of a 1080p screen. Under 1100 px wide the sidebar starts folded and opens over the page. Under 900 px high its folded strip gets tighter, and under 570 px it leaves out the monitors. `desktop/tests/layout.test.mjs` opens every screen at every size and fails on anything cut off or overlapping.

## A new theme

1. Change `theme/app.json` and run `node theme/build.mjs`. `tests/contract/colors.test.mjs` checks that text stays readable on every surface.
2. Run `npm run look -- all --compare` and look at each screen.
3. Change parts before screens. A screen that needs its own color usually means a part is missing.
