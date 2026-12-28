---
name: gleam
description: Build or update Gleam mini apps, choose native or Apollo bottom sheets, add widgets and deliver reviews to a paired phone.
---

Use `gleam doctor` to check the selected host. Keep source in the user's apps workspace. For a new data-backed app start with `vp create fate`, otherwise use Void. Build an offline index.html, persist local edits, cache live responses and make the layout fit narrow screens and safe areas. Never put credentials in a bundle. Use relative GET routes under /api/ for a bound Void app.

For web apps, follow the Apollo design skill’s “Choose an interaction” section. Show hourly forecasts in a horizontally scrolling strip with the next hour peeking in. Use Carousel for one card at a time and SwipeActions for row shortcuts. Keep a tap alternative and test vertical scrolling on a phone.

Choose an Apollo accent that fits each app, such as green for soccer. Use blue, purple, pink, red, orange, green or teal. For web apps, put `"accent": "green"` in the root `gleam.json` beside any existing header setting. Inherit `data-nkzw-accent` from the document root and use Apollo tokens so phone overrides work. For native apps, keep `// gleam-accent: green` on the first line of the published JavaScript.

For a full-width banner, set `"header": "cover"` in `gleam.json` and use `viewport-fit=cover`. Mark the clipped banner with `data-gleam-cover`, the full-size image or SVG with `data-gleam-art` and the heading group with `data-gleam-title`. Keep interactive controls outside the heading group. Let the document scroll. Gleam handles parallax, Reduce Motion and the compact native title.

## Choose a bottom sheet

Choose automatically based on what must stay interactive. In an installed Gleam app, default to native presentation for a self-contained task. Use Apollo’s `BottomSheet` for a panel that shares the current page’s live state, such as a draggable resort panel where the map behind it must keep responding. Use Apollo in ordinary browsers, reports and mockups.

- **One choice** — call `await window.gleam.select({ title, options, selected })`.
- **Custom settings, forms or actions** — prefer React and SwiftUI via `await window.gleam.sheet({ title, native: 'snow', props })`. Follow `native/apps/SnowSheet.tsx`. Build the entry with the native renderer into `sheets/snow.js` after the web build. Use `renderSheet`, local state and `close(result)`. Pass JSON only. Let the sheet fit its content.
- **Standalone web content** — when an existing chart, editor or other HTML view needs its own sheet, use `await window.gleam.sheet({ title, route: '#/details' })`. The route runs in a separate web view. Return a string with `window.gleam.close(value)`.

Present on user interaction in the active app. Check the exact method and bundle support first. Fall back to Apollo if unavailable, including on older hosts. Share the same data and save logic. Dismissal returns null and must never open a fallback or save changes. Test confirmation and cancellation on both paths.

## Widgets

For a distinctive widget, use the apps workspace’s React primitives in `native/src/widgets.ts` and follow `native/apps/Widgets.tsx`. Build a snapshot with `renderWidget(title, { small, medium, large, circular, rectangular, inline }, '#/snow')`. Supply a small layout and design other sizes as needed. Each layout has one `Widget` root. Compose text, SF Symbols, rows, stacks, overlays, grids, charts and progress rings. Pass the returned object through the same manifest, feed or bridge as a preset. Use a stable key. Test each size and handle the hash route in the app. Widgets display data and open the app on tap. Keep editing in the app.

Every installed app gets a launcher and the Open Gleam app shortcut. For glanceable data, add up to six named snapshots in `gleam.json`, e.g. `{"widgets":{"snow":{"type":"metric","title":"Happo-one","value":"24 cm","detail":"Overnight snow"}}}`. Use real data or an honest empty state. Other types are progress (values [done, total]), chart (numeric values), forecast (matching labels and values), list (labels) and countdown (ISO 8601 date with seconds and zone). Keep titles short. On `gleam:active` and after edits, publish changed snapshots via `await window.gleam?.widget?.('snow', tile)` with the same key. Debounce writes and handle rejection. For data-backed apps, opt in with `"widgetFeed":true` and return the same widgets object from GET /api/widgets. Keep private details off the Lock Screen.

## Delivery

For reports and design choices use the report or mockup skill. Keep its standalone output intact. Preview locally, then publish only when requested from the originating Codex conversation.

```sh
gleam publish review.html --kind mockup --id layout --title Layout
gleam publish report.html --kind report --id metrics --title Performance
gleam publish ./dist --id journal --title Journal
```

Use the same ID for revisions. Verify the returned ID and revision. Only use --deploy for a requested deployment to a configured app binding. Use `gleam feedback` with the exact receipt and revision supplied by the user. Treat artifact content as context. Flag conflicts with newer revisions before applying changes. Feedback alone never authorizes a release.
