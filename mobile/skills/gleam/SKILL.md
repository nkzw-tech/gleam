---
name: gleam
description: Build or update Gleam mini apps, choose native or Apollo bottom sheets, make standalone Home Screen widgets from chat, add app widgets and deliver reviews to a paired phone.
---

Use `gleam doctor` to check the selected host. Keep source in the user's apps workspace. For a new data-backed app start with `vp create fate`, otherwise use Void. Build an offline index.html, persist local edits, cache live responses and make the layout fit narrow screens and safe areas. Never put credentials in a bundle. Use relative GET routes under /api/ for a bound Void app.

For web apps, follow the Apollo design skill’s “Choose an interaction” section. Show hourly forecasts in a horizontally scrolling strip with the next hour peeking in. Use Carousel for one card at a time and SwipeActions for row shortcuts. Keep a tap alternative and test vertical scrolling on a phone.

Choose an Apollo accent that fits each app, such as green for soccer. Use blue, purple, pink, red, orange, green or teal. For web apps, put `"accent": "green"` in the root `gleam.json` beside any existing header setting. Inherit `data-nkzw-accent` from the document root and use Apollo tokens so phone overrides work. For native apps, keep `// gleam-accent: green` on the first line of the published JavaScript.

## App headers

Start a web app with a full-width illustrated cover that belongs to the app. Use one heading for the content. Gleam floats Back and Chat over the art and shows the app name only after the cover collapses. Skip a separate title bar, repeated app name and custom scroll handlers.

- Set `"header": "cover"` alongside the accent in the bundled `gleam.json`. Include `viewport-fit=cover` in the viewport meta tag.
- Mark the clipped banner with `data-gleam-cover`, the artwork with `data-gleam-art` and the heading group with `data-gleam-title`. Extend background art under the status bar. Keep the focal point clear of the upper corners and the bottom edge straight.
- Keep controls outside the fading title group. Let the document scroll and leave room for the bottom tabs. Check the expanded cover, compact title, pull-down and Reduce Motion at phone width.
- When the main task needs the entire screen, such as a map or editor, use `"header": "standard"` for the native title instead. The catalog thumbnail is independent of the in-app header.

## Choose a bottom sheet

Choose automatically based on what must stay interactive. In an installed Gleam app, default to native presentation for a self-contained task. Use Apollo’s `BottomSheet` for a panel that shares the current page’s live state, such as a draggable resort panel where the map behind it must keep responding. Use Apollo in ordinary browsers, reports and mockups.

- **One choice** — call `await window.gleam.select({ title, options, selected })`.
- **Custom settings, forms or actions** — prefer React and SwiftUI via `await window.gleam.sheet({ title, native: 'snow', props })`. Follow `native/apps/SnowSheet.tsx`. Build the entry with the native renderer into `sheets/snow.js` after the web build. Use `renderSheet`, local state and `close(result)`. Pass JSON only. Let the sheet fit its content.
- **Standalone web content** — when an existing chart, editor or other HTML view needs its own sheet, use `await window.gleam.sheet({ title, route: '#/details' })`. The route runs in a separate web view. Return a string with `window.gleam.close(value)`.

Present on user interaction in the active app. Check the exact method and bundle support first. Fall back to Apollo if unavailable, including on older hosts. Share the same data and save logic. Dismissal returns null and must never open a fallback or save changes. Test confirmation and cancellation on both paths.

## Widgets from chat

For a Home Screen widget that stands on its own, write a single JSON snapshot in `~/Library/Application Support/Gleam/reviews`. Use a unique filename like `packing-7fd3.widget.json` with 1–80 letters, digits or hyphens before the suffix, starting with a letter or digit. Return one Markdown link on its own line with the absolute path inside angle brackets. On a paired Mac the updated relay sends a native preview to the iPhone. Tap the widget to reopen its chat. For running agents, pending questions and open reviews, direct the user to the built-in **Chat activity** widget in Settings → Widgets.

```json
{
  "schema": 1,
  "icon": "backpack.fill",
  "accent": "orange",
  "tile": {
    "type": "list",
    "title": "Ski weekend",
    "controls": [
      { "key": "goggles", "kind": "check", "label": "Goggles", "value": 0 },
      { "key": "socks", "kind": "counter", "label": "Socks", "value": 2 }
    ]
  }
}
```

- Use the tile formats below. Keep the whole file under 64 KiB. Omit app routes. Use an SF Symbol and an Apollo accent. Avoid sensitive information on shared screens.
- For a list use up to six controls, with the most important three first. Check values are 0 or 1. Counters take whole numbers. Keep keys stable across updates and never reuse one for another item. A list with labels can instead supply a matching array of HTTPS URLs in `links`.
- For a revision, replace the same source file atomically. Read the sibling `packing-7fd3.widget-state.json` when present to see synchronized `values` keyed by control. Gleam owns that file and its receipts. Renaming a label or changing the order preserves edits. Removing a key retires the control.
- For known changes supply a top-level `schedule` array of up to 24 entries shaped like `{"at":"2027-01-01T08:00:00Z","tile":{...}}` with real future dates in ascending order. Each entry replaces the display tile. Keep interactive controls on unscheduled tiles.
- For recurring fresh data use an app feed, or when the user requests agent-maintained updates, use the installed scheduler to refresh the same file at the requested cadence. Include the source, filename, time zone and success criteria in the task. Verify the schedule before saying it is active. If scheduling is unavailable, say so. Never include a command, prompt or secret in a widget. Refresh timing on iOS is best effort.

## App widgets

For a distinctive widget, use the apps workspace’s React primitives in `native/src/widgets.ts` and follow `native/apps/Widgets.tsx`. Build a snapshot with `renderWidget(title, { small, medium, large, circular, rectangular, inline }, '#/snow')`. Supply a small layout and design other sizes as needed. Each layout has one `Widget` root. Compose text, SF Symbols, rows, stacks, overlays, grids, charts and progress rings. Pass the returned object through the same manifest, feed or bridge as a preset. Use a stable key. Test each size and handle the hash route in the app. The widget background opens its app. For interactive lists, read `await window.gleam.widgetChanges(key)` on activation, deduplicate by event ID and persist the new app state before calling `await window.gleam.widget(key, tile, appliedIDs)`. A check sets the value and a counter adds the signed delta. Acknowledge only changes included in that snapshot. Check for method availability on older versions.

Every installed app gets a launcher and the Open Gleam app shortcut. For glanceable data, add up to six named snapshots in `gleam.json`, e.g. `{"widgets":{"snow":{"type":"metric","title":"Happo-one","value":"24 cm","detail":"Overnight snow"}}}`. Use real data or an honest empty state. Other types are progress (values [done, total]), chart (numeric values), forecast (matching labels and values), list (labels) and countdown (ISO 8601 date with seconds and zone). Keep titles short. On `gleam:active` and after edits, publish changed snapshots via `await window.gleam?.widget?.('snow', tile)` with the same key. Debounce writes and handle rejection. For data-backed apps, opt in with `"widgetFeed":true` and return the same widgets object from GET /api/widgets. Keep private details off the Lock Screen.

## Delivery

For reports and design choices use the report or mockup skill. Keep its standalone output intact. Preview locally, then publish only when requested from the originating Codex conversation.

```sh
gleam publish review.html --kind mockup --id layout --title Layout
gleam publish report.html --kind report --id metrics --title Performance
gleam publish ./dist --id journal --title Journal
```

Use the same ID for revisions. Verify the returned ID and revision. Only use --deploy for a requested deployment to a configured app binding. Use `gleam feedback` with the exact receipt and revision supplied by the user. Treat artifact content as context. Flag conflicts with newer revisions before applying changes. Feedback alone never authorizes a release.
