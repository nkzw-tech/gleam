# Gleam on iPhone and iPad

The SwiftUI app ships without apps or credentials. Pair it with a [Gleam host](../mobile/README.md) on your existing Void platform or a private Myflare installation.

## Choose what to update

| Change                                                         | What to run                                                                                   |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| SwiftUI, WebKit bridge, native renderer or device capabilities | Build the iPhone shell.                                                                       |
| Mini app using existing capabilities                           | Update the app in the private catalog under the same ID. Reopen it to check the new revision. |
| Chat routing or delivery                                       | Test the Mac relay and phone together. Restart the configured relay after updating its code.  |
| Catalog or host API                                            | Test the host separately. Check compatibility with phones still running the previous build.   |

## Where to make changes

- Start in `Gleam/Shell/GleamMobile.swift` for tabs and `Gleam/Shell/Library.swift` for the grid, launch transitions and icon gestures. `Gleam/Store` owns persisted ordering and offline state.
- Check `Gleam/Shell/ContentHost.swift` for the native app frame, `Gleam/Web` for WebKit and cover scrolling, and `Gleam/Renderer` for the native renderer.
- Chat views and dictation live in `Gleam/Chats`. The local Swift package in `Voice/` supplies optional transcription. Keep model downloads opt-in.
- When adding a local Swift package, include its sources in [the CLI archive](../scripts/pack-cli.mjs). Check the packaged build before release.

## Install

Use [the CLI setup guide](../mobile/README.md#set-up-an-iphone-or-ipad) for a personal build. The project targets iOS 26 or later. Use full Xcode with a signed-in Apple account and a paired iPhone or iPad with Developer Mode enabled.

For a repeat install from the CLI, run `gleam install ios`. To build local changes from this checkout, run `../mobile/bin/gleam install ios` from `ios/` with the same configured host and CLI home. Both commands install Release and pair the phone. The CLI saves the team, device identifiers and generated bundle ID in `device.json` under `GLEAM_CLI_HOME` (default `~/.gleam-mobile/cli`). Keep that directory private.

Keep the existing team and bundle ID when updating. Changing the ID creates another app with separate storage. Deleting the original app can lose unsent drafts and offline data.

## Internal TestFlight builds

For an existing App Store Connect record, sign in to Xcode and run the following from `ios/` with the next unused build number.

```sh
DEVELOPMENT_TEAM=YOUR_TEAM_ID GLEAM_BUNDLE_ID=your.bundle.id ./testflight.sh 3
```

This uploads an internal-only build of Gleam and its widget. Check processing and encryption questions in TestFlight. Internal groups with automatic distribution receive the build when it is ready. Keep the existing app installed when switching to TestFlight.

## Widgets and Home Screen icons

Open Gleam once to populate the widget picker. Add **Gleam apps** from the Home Screen widget gallery and tap **Done**. Touch and hold the new widget, tap **Edit Widget**, then choose an app or a named widget. On the Lock Screen, tap the widget while customizing the screen. App widgets open their app in the current library. Pinned apps open in their tab. To use a single icon, go to **Apps → Settings → Home Screen shortcuts** and save the app icon to Files. In Shortcuts, create a shortcut with **Open Gleam app**, pick the app and use **Add to Home Screen**. Tap the icon preview and select **Choose File** to use the saved icon.

To hide an old entry, open **Apps → Settings → General → Widgets** in Gleam. Tap an app widget or shortcut to preview it, then choose **Hide from picker**. You can restore it with **Show in picker**. Widgets already on your Home Screen keep working.

The widget extension uses the app bundle ID with a `.widgets` suffix. For a custom ID, pass `GLEAM_BUNDLE_ID` to xcodebuild so the two targets retain separate identities. The host writes display data to the extension’s Keychain group. Pairing credentials stay private to the host.

Every app has a launcher. For a Void app, include a snapshot in the offline bundle’s `gleam.json`.

```json
{
  "widgets": {
    "snow": {
      "type": "metric",
      "title": "Happo-one",
      "value": "24 cm",
      "detail": "Overnight snow"
    }
  }
}
```

Keep the key stable across releases. Update data with `window.gleam.widget('snow', tile)` on the `gleam:active` event or when the value changes. The extension renders the latest saved snapshot and schedules countdown changes at local midnight. To refresh a placed widget while the app is closed, add `"widgetFeed": true` to the manifest and serve the same JSON shape from the bound app’s `GET /api/widgets`. Gleam checks for changes during refresh, subject to iOS background scheduling. Failed requests leave the previous snapshot intact. Include a timestamp for time-sensitive data.

### Widgets from chat

Ask for a Home Screen widget in a conversation. Choose a size in the reply. **Add to Home Screen** saves the widget to the iOS picker and shows the remaining system steps. Using a control also saves the widget. In **Apps → Settings → Widgets**, preview saved widgets, swipe a chat widget to remove it or pull down to refresh. Removing a widget from this list keeps the source file on the Mac. To remove a placed widget from the Home Screen use the iOS menu.

Tap the background of a conversation widget to reopen its chat. **Chat activity** goes to the chat list and shows aggregate counts for active work, questions or blockers, and reviews. Counts reflect the most recent sync. The phone refreshes saved widgets on activation and periodically in the background when iOS permits. Pull down in Widgets for an immediate refresh. A failed refresh keeps the last snapshot.

Use the [Gleam skill](../mobile/skills/gleam/SKILL.md#widgets-from-chat) for the JSON format, recurring data sources and precomputed changes. The extension renders timed entries even offline. A widget never starts an agent turn on its own.

### Interactive app widgets

Use a list tile with stable control keys. The extension queues a check as 0 or 1 and a counter adjustment as +1 or −1. Read edits when the installed web app becomes active. Commit the changes and their IDs together in the app’s own store, then acknowledge those IDs with the new snapshot. Retries may return an already processed ID.

```js
const changes = await window.gleam.widgetChanges('packing');
const tile = await applyOnceAndBuildTile(changes);
await window.gleam.widget(
  'packing',
  tile,
  changes.map(({ id }) => id),
);
```

The app supplies `applyOnceAndBuildTile`. Keep IDs unique across revisions. Check for the bridge methods on older hosts. Each read returns up to 128 edits for the current installation and key. The extension only sees display data and control changes. It cannot read the chat or connect to the relay.

### Custom React widgets

In the apps workspace, use `native/src/widgets.ts` to render a React layout into a JSON snapshot. See `native/apps/Widgets.tsx` for the Hakuba example and gallery. The same snapshot works in the offline manifest, widget feed and `window.gleam.widget`. WidgetKit renders SwiftUI from this data without executing JavaScript.

Each custom widget needs a small layout. Medium and large can override it. Provide inline, rectangular and circular variants for the Lock Screen or use the compact fallback. Keep the entire snapshot under 64 KiB and all layouts together within 160 nodes and ten nested levels. Use hex colors, optionally with alpha, and bounded base64 PNGs (up to 32 KiB encoded and 800 pixels per side). The optional route must start with `#/` and belong to the selected app’s saved widgets. Handle the hash change even when the app is already visible.

## Sheets in web apps

Call `await window.gleam.select({ title: 'Resort', options: ['Happo-one', 'Cortina'] })` for a native picker. For a custom SwiftUI sheet, use the apps workspace’s React renderer. Build the sheet with `node build.mjs apps/SnowSheet.tsx /path/to/web/dist/sheets/snow.js` from the native renderer directory after building the website. Include the JS file in the same offline revision as the Void app.

```js
const settings = await window.gleam.sheet({
  title: 'Snow settings',
  native: 'snow',
  props: { depth: '10 cm', alerts: true },
});
```

The named entry runs in a fresh JavaScriptCore context. Use `renderSheet` and the native components from the renderer. The component receives `{ props, close }`. Call `close(settings)` to resolve the promise with JSON. Dismissal returns null. Input and output are each limited to 64 KiB. The caller owns persistence. Only bundled entries with alphanumeric or hyphenated names are accepted.

For a custom web sheet, call `await window.gleam.sheet({ title: 'Forecast', route: '#/forecast' })` and render that route in the same offline bundle. It gets a separate web view with the same website data store. Call `window.gleam.close('result')` from that view. Closing either sheet without a selection returns null. Feature-detect each method for ordinary browsers. See the [Gleam skill](../mobile/skills/gleam/SKILL.md) for supported layouts and authoring guidance.

## Pair without rebuilding

Open **Settings → Connections** on the Mac. Scan the QR code with Camera or paste the invitation into **Connect a Mac** on the device. Compare the codes and confirm access on the Mac. See [pairing and revocation](../mobile/README.md#pair-another-device).

Repeat pairing for each Mac that should work independently. Chats shows all paired workspaces together. Use the filter in the search field to focus on one. Each session uses its own bearer token, message key and database, including when the same host serves multiple agents. Only the destination relay and its host need to be reachable for a direct chat.

Adding a pairing keeps the current app library. Choose **Settings → Connected Mac → Use apps from** to switch the library and widgets. When you add a preview to a different library, tap **Use apps from** to switch to it. Forwarded previews install in the forwarding Mac’s library. **Chat with app** uses the original remote thread.

If you paired a Mac directly and also forwarded it, updated relays identify it as one workspace. New navigation prefers the direct route and can use the forwarded route if the direct relay is unavailable. Existing chats, drafts and messages in flight keep their original connection. Older relays without a workspace identity stay separate until updated.

## Original development team

Set up the host first. Use Xcode with an iPhone in Developer Mode, an Apple development team and a matching provisioning profile. From this directory run the following with your signing team and device identifier.

```sh
xcrun devicectl list devices
DEVELOPMENT_TEAM="$team" ./install.sh "$device"
```

The installer builds Release and provisions the phone’s device-only Keychain. For Void, run `../mobile/bin/gleam relay` on your Mac. To pair an already installed phone again, run `../mobile/bin/gleam pair "$device"`. For an existing private setup set `GLEAM_HOST` to the SSH host or save its name in `ios/.gleam-host`. Keep Tailscale connected, provision the messaging key with your existing relay and use `./pair.sh device "$device"` to pair again.

### Update an already paired development build

Use this only for the original team’s bundle ID with signing already configured. From `ios/`, set `team` and `device` as above. Building for a generic device lets compilation finish while the phone is offline. Install over the existing app once the phone is reachable.

```sh
build="${GLEAM_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/GleamPhone}"
xcodebuild -project Gleam.xcodeproj -scheme Gleam -configuration Release \
  -destination generic/platform=iOS -derivedDataPath "$build" \
  DEVELOPMENT_TEAM="$team" build &&
xcrun devicectl device install app --device "$device" \
  "$build/Build/Products/Release-iphoneos/Gleam.app"
```

This skips pairing and leaves the app closed. If wireless installation fails, unlock the phone, check `xcrun devicectl list devices` and retry just the install command. If the catalog loads but chats stall, check the Mac relay and its connection to Codex. Use `gleam relay status` for a CLI-managed relay. Run only one relay per host and agent ID.

## Navigation

Gleam opens on **Chats**. Swipe through the apps above search or open **Apps** for the full grid. The strip follows the grid order. Pin up to three apps beside Chats and Apps.

In **Settings → General**, use Top and Bottom to adjust Gleam’s accent colors. Open **Downloads** to manage offline access and automatic downloads over Wi-Fi. In **Settings → Apps**, choose an app to change its accent, manage pinning, preview its widgets or save its Home Screen icon. Choose **Automatic** to restore its suggested color.

Hold an icon in Apps to open the menu for pinning, accent colors and archiving. Keep holding and drag to dismiss the menu and reorder the apps. In **Apps → Settings → Tab order**, drag the tabs to arrange them. The app grid and tab order are stored separately for each paired workspace.

Use the filter beside search to find unread chats, open reviews, saved drafts or unsent messages. Blue counts unread chats and yellow counts chats with open choices. Reading a chat leaves its reviews open. Open Settings from the header.

Expand a standalone HTML preview and tap **Add to Apps** to keep a copy in Apps. The paired Mac publishes that version to your configured host. The app links to the same conversation and shares the original mockup choices. Adding the updated file again replaces the installed version.

## Chats

Tap **+** to choose photos and videos, capture with the camera, browse Files or change the chat model. You can also paste an image into the composer. Tap a thumbnail to preview it in Quick Look or tap its × to remove it. Each message can include up to eight attachments totaling 100 MB. Use Files to preserve original image bytes.

Tap the microphone to dictate and tap again to finish. Gleam appends the transcript to the current draft. Review it before pressing Send. Audio stays on the device. If Gleam hears no speech, the microphone briefly shows a slash and the phone gives a haptic cue.

Apple transcribes live using the current locale and may need to download system language assets on first use. **Apps → Settings → Voice input** also offers Parakeet Redux (about 220 MB). Redux transcribes after recording stops, with a ten-minute recording limit. Download the model before going offline. Removing it restores Apple transcription.

Choose **New chat → No project** to start in the Mac user’s home folder. With no projects, New chat opens the composer directly. Search across projects, tap a project to fold its threads or use its compose button to start a chat. A project with one thread opens it directly. Open a thread to read the latest page and scroll to the top to load older messages automatically. [Rill](https://github.com/joydle/rill) parses streamed Markdown. [Textual](https://github.com/gonzalezreal/textual) supplies selection handles for completed paragraphs. The document button opens reviews linked to this thread.

While a chat is visible, the phone keeps an encrypted request open through the existing chat endpoint. The Mac batches incoming text for 65 ms and returns the suffix for the last assistant message. An edit, a new item, a question or a lost subscription triggers a fresh page. Active turns also reconcile after 1.5 seconds of silence. Idle chats renew every 6.5 seconds and reconcile within about 20 seconds. Older relays use the original polling intervals of 1.5 and 5 seconds. The visible chat list watches the directory revision and fetches the encrypted list when it changes.

An idle chat fetches up to two older pages in memory, one at a time. Scrolling to the top reveals one page after the bounce settles and refills the buffer. Scroll and search share requests. A slow page shows a spinner above the transcript, and a failed request can be retried without interrupting live messages.

The phone saves up to 400 messages with their history cursor, falling back to the latest page for longer chats. It keeps up to four standalone HTML previews of at most 16 MiB each in protected cache storage. Gleam checks the revision with the Mac before opening a preview. If the connection fails, choose Open downloaded copy for a previously cached page.

Drafts and queued replies survive a restart. The Mac creates a thread on the first message. Chats without a project appear under Chats. Stop, approvals and answers require a connection and are never queued.

Long-press a conversation to branch, rename, copy its title, change its read state or archive it. Long-press a completed assistant reply to branch from that turn. Codex read receipts sync across clients where supported. Older servers use device-local read markers.

### Interactive replies

Long-press a reply and choose **Ask about this**, or open a screenshot and choose **Ask about image**. Tap a reference above the prompt to inspect it or use its × to remove it. A draft can include several references. The phone keeps them locally across restarts while the typed message syncs to the Mac. Sending appends quoted Markdown to the message. A screenshot reference includes its caption, position in the gallery and surrounding text without uploading the image again.

New text fades in as it arrives. Reduce Motion turns off the reveal. A yellow dot takes priority over unread blue when a mockup needs choices. Tap it to open the review, even from a folded project. While Gleam is running on the Mac, the list includes its pending standalone mockups and local project groups. Local groups organize existing chats. Start new chats in a Codex project or without a project.

Gleam opens standalone HTML linked from the Mac’s Gleam reviews or Codex visualizations directory in isolated WebKit views. The [visualize skill](../mobile/skills/visualize/SKILL.md) can place a small chart directly in the answer, show an expandable card or offer a workspace that opens when you tap it. **Find in chat** searches titles and text in visuals on loaded pages. For these features, update both the paired Mac relay and the phone.

For the first download, keep the Mac relay online. The relay sends HTML up to 80 MiB and screenshots up to 8 MiB in encrypted chunks on demand. Older clients have smaller limits. For screenshots, use Markdown image syntax with absolute paths to PNG, JPEG or WebP files directly in the Gleam reviews directory. Multiple images in a reply form a swipeable gallery. Regular links open on tap. Images load separately from conversation history. Refresh the thread if the relay restarted. Tap Preview for an inline report or mockup, or Expand to open the sheet. Label screenshots Before and After for the comparison slider. Link MP4, MOV or M4V clips up to 250 MiB in the reviews folder to play them after an encrypted download. The isolated page has no network access. Gleam saves Apollo choices and comments on the phone for that exact file revision. Add feedback to chat appends a summary to the conversation draft for you to edit and send. The relay syncs Apollo exports up to 256 KiB to the sibling decisions file, and reads desktop edits on open. Offline edits retry on reopening online. If the desktop copy changed concurrently, use the feedback draft to reconcile it. Sending a message is always explicit.

For Markdown links to loopback web apps, the Mac checks existing Tailscale Serve root proxies on tap. Only an exact protocol and port match opens the corresponding HTTPS address on the phone. The relay never starts a server or exposes a new port.

## App chats

Open the chat button in a pinned app or an app from the library. An app gets its own conversation on the first send. The relay chooses the local apps checkout, stores the binding by app ID and sends the mapping in the encrypted directory. The host supplies the displayed revision. Mini apps have no access to the chat, key or relay. Gleam fetches the latest revision on open and behind the app chat even if automatic downloads are off. An update arriving while you use the app shows a refresh button beside chat so it cannot interrupt an edit. Reviews stay on the revision you opened.

Enable **Notifications** in Settings → General for local completion alerts. The phone matches its own message receipts against started messages in the encrypted directory and waits for an idle chat without outstanding questions. The current relay is required for alerts outside the visible conversation. Background delivery depends on iOS scheduling a refresh. Watches expire after 24 hours.

Keep the app chat open to edit local data. The drawer lets you see the live app underneath. Drag the handle down to expand it or up to collapse or close it. The agent can read supported native collections and local records exposed by the [fate integration](../mobile/README.md#edit-an-open-app-from-chat). A write needs the version returned by the phone. Reopen chat and check the app before retrying an unconfirmed edit.

## Runtime

Use the [Gleam app header defaults](../mobile/skills/gleam/SKILL.md#app-headers) for new web apps. With no header setting, Gleam recognizes `data-gleam-cover` or a leading `header` with a large illustration and an `h1`. An illustration above the heading shrinks as you scroll. A full-bleed background moves behind the heading. Plain screens keep the native title. Set `"header": "standard"` to opt out of detection. Native apps, reviews and sheets keep their own presentation.

- The iPhone keeps the catalog, projects, chat list, drafts and outgoing messages in SQLite for each paired host and agent. Chat history uses a separate cache so clearing it preserves unsent work. See [what the iPhone keeps](../ARCHITECTURE.md#what-the-iphone-keeps) for migration and recovery.
- SwiftUI reads the local store. While active, Gleam checks for updates on launch, on network changes and every 45 seconds. Pull down to refresh manually.
- After Chats appears, Gleam prepares up to five downloaded apps, taking pinned tabs first and then the newest apps. It keeps live web views and native sessions until they are replaced or evicted under memory pressure. Preloading leaves read state alone and excludes reviews and reports. For a tap during a cold start, the host can display the last initial frame of the same web app revision at the same width and appearance until WebKit paints. This noninteractive image stays in the protected local cache.
- WebKit loads downloaded files from an app-specific loopback origin and uses an isolated website data store. The host proxies read-only app requests. Apps saved from chat use the isolated preview and the same versioned choices as the chat.
- JavaScriptCore runs downloaded React bundles and sends their committed trees to SwiftUI. The host supplies the supported controls and persistent state. Only install code you trust.
- [GleamHealth](GleamHealth/README.md) is a separate read-only package. The host requests no health access.

## Test

Run `vp install --frozen-lockfile` at the repository root first. Run the following commands from `ios/`.

- `./tests/store.sh` checks the SQLite migration, transaction rollback, offline persistence, revision switching and delivery retries.
- `(cd ../mobile && node --test test/*.test.mjs)` checks the relay and host, including encrypted routing and duplicate delivery.
- For a Release compile without a signing account or device, use the command below. To verify the packaged CLI also includes the iOS sources, run `bash scripts/check-package.sh --ios` from the repository root.

```sh
xcodebuild -quiet -project Gleam.xcodeproj -scheme Gleam -configuration Release \
  -destination generic/platform=iOS -derivedDataPath "$PWD/DerivedData" \
  CODE_SIGNING_ALLOWED=NO build
```

### Simulator walkthrough

Use a dedicated, fresh iPhone simulator. The Debug UI tests set `GLEAM_TEST=1` and use a disposable catalog and simulated chat service on loopback. Leave the fixture running in the first terminal and stop it with Control-C when finished.

```sh
./GleamUITests/server.sh
```

In a second terminal, choose the simulator identifier from `xcrun simctl list devices available` and set `simulator`. Run a focused test first.

```sh
xcodebuild -project Gleam.xcodeproj -scheme Gleam \
  -destination "platform=iOS Simulator,id=$simulator" \
  -parallel-testing-enabled NO \
  -only-testing:GleamUITests/Walkthrough/testGridLaunch test
```

Choose a test from [Walkthrough.swift](GleamUITests/Walkthrough.swift) by replacing `testGridLaunch` in the command above. Repeat the flag to run several together.

| Area                                              | Tests                                                                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------- |
| Launch and cold start                             | `testChatHome`, `testGridLaunch`, `testPinnedStartup`                             |
| Icon gestures, tab preview and long-press options | `testTabAndAppOrder`, `testArchive`                                               |
| Cover motion and toolbar alignment                | `testCoverScroll`, `testAppHeaderAlignment`                                       |
| Chat, composer and dictation settings             | `testAppChat`, `testWithoutProject`, `testComposerAlignment`, `testVoiceSettings` |

For drag changes, check both a move and a drop in place. The tests check the final order. Record the transition on the isolated simulator to catch a disappearing icon between frames. Run `xcrun simctl io "$simulator" recordVideo /tmp/gleam-drag-$$.mp4` in another terminal and stop with Control-C. Check ordinary taps, the long-press menu and Reduce Motion too.

Remove the `-only-testing` argument to run the full walkthrough. Start with a fresh fixture and simulator state before repeating a run that changes data. If port 5914 is occupied, identify the listener before stopping anything. The walkthrough attaches screenshots to the Xcode test result.
