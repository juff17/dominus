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
- **Output tokens** and **tries**: everything written up to that picture, and how often a drawing tool was called.
- **Problems a try**: what the tool sent back, such as labels that overlap. Mermaid has no layout check, so there a refused source counts as one.
- **Quality**, 0 to 10: correct (4), readable (3) and clean (3), scored by [the rubric](rubric.md). The judge sees the request and the picture on the app's background, and not the mode.

Each request holds all its facts, so no time goes to reading code.

RESULTS
