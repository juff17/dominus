# How fast and how well diagrams are drawn

Draws a fixed set of complex requests with real Claude, in both modes of the `make-diagram` skill, and scores every picture.

```
node tests/evals/diagrams/run.mjs --name latest
```

It uses your own Claude login and takes about 5 minutes and 48 drawings, each scored by one more call. The table prints at the end, and `results/<name>.json` keeps every run.

| Option | What it does |
|---|---|
| `--only system-map,sequence` | draws only these requests |
| `--mode quality` or `mermaid` | draws in one mode |
| `--runs 3` | how often each request is drawn |
| `--at 6` | how many run at once |
| `--model`, `--effort`, `--judge` | the model that draws, its effort, and the model that scores |
| `--plugin <folder>` | measures another copy of the plugin, such as one from an older commit |
| `--requests <file>` | uses another list of requests, such as `unseen.json` |
| `--from <folder>` | scores the pictures of an earlier run again, without drawing |

## What is measured

- **Seconds**: from the first request to Claude until the picture shows. Starting Claude Code isn't counted. It splits into reading the skill, the first draw and retries.
- Times, tokens and tries are medians over the runs that showed a picture. A run that showed none scores 0.
- **Output tokens** and **tries**: everything written up to that picture, and how often a drawing tool was called.
- **Problems a try**: what the tool sent back, such as labels that overlap. Mermaid has no layout check, so there a refused source counts as one.
- **Quality**, 0 to 10: correct (4), readable (3) and clean (3), scored by [the rubric](rubric.md). The judge sees the request and the picture on the app's background, and not the mode.

Each request holds all its facts, so no time goes to reading code.

## Results

Opus 5.6 at medium effort, 2027-01-01. Medians over 3 runs of 8 requests, and 2 runs of the 4 in `unseen.json`.

| | Seconds | Output tokens | Quality | Mean quality |
|---|---|---|---|---|
| High quality, before (`baseline`) | 37.6 | 4299 | 9 | 9.4 |
| High quality, after (`after`) | 7.05 | 504.5 | 9 | 9.3 |
| Mermaid, before | 10.75 | 860 | 7.5 | 7.0 |
| Mermaid, after | 9 | 699 | 8 | 7.8 |
| High quality, unseen requests, before | 48.45 | 5240 | 9 | 9.1 |
| High quality, unseen requests, after | 9.15 | 575.5 | 8.5 | 8.4 |

The layouts were tuned on `requests.json`. On requests they weren't tuned on, high-quality mode is five times faster and scores slightly lower than before. Lines that cross in swimlanes and labels close to another line are the usual faults.

High-quality mode is both faster and clearer than Mermaid on complex requests, so the skill uses it by default. Mermaid is for when the user asks for it, and for table relations and number charts, which no layout draws. Two simple requests, tried twice each, took 5 to 7 seconds and scored 9 or 10.
