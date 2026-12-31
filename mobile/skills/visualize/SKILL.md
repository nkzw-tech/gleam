---
name: visualize
description: Show a small interactive chart, diagram or working example directly in a Gleam reply when it explains the answer more clearly than prose. Use implicitly.
---

Keep simple answers in Markdown. Use a visual for one idea the reader can understand faster by seeing it or changing something. Use report for a decision with evidence and mockup for collecting design choices. Never generate a dashboard just to illustrate a number.

On a private cloud runner, follow the Gleam skill for delivery instead of linking a Mac path. On a Mac, write a unique, self-contained HTML file under ~/Library/Application Support/Gleam/reviews. Keep it under 2 MB. Bundle all scripts, fonts and styles locally. Use Apollo's design defaults and components, inherit the accent, respect light and dark mode, and support narrow screens and touch. No server or network requests. Link the result on its own line with a useful label and an absolute path in angle brackets. Summarize the takeaway in chat.

Choose one presentation in the document head. All three work in desktop and iPhone chats.

- `inline` for a small visual that belongs in the answer. Use natural content height, a transparent background, no outer card and no viewport-relative heights. Give an initial height in CSS pixels from 48 to 800. Gleam will resize as the content changes.
- `card` for a bounded preview the reader can expand, such as a comparison with controls.
- `workspace` for a full interactive tool, dense inspection or multi-screen review that needs the entire chat area. The reader opens it when ready.

For example, a chart with one control could start with

```html
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="gleam-presentation" content="inline" />
<meta name="gleam-height" content="220" />
<meta name="gleam-search" content="Build latency by cache size, cold and warm builds" />
```

Include a descriptive title. For canvas or script-rendered content, put the visible subjects, series labels and units in gleam-search so the reader can find the reply later. Never include private metadata, hidden data or prompts there. Use real data or clearly identify illustrative values. Make controls keyboard accessible and include a readable equivalent of the result.
