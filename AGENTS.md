# Working on Gleam

Read [the architecture](ARCHITECTURE.md) before changing routing, delivery, installation or app runtimes. Keep machine-specific paths, device names, credentials and personal apps outside the repo.

For mini apps and reviews, follow the [bundled Gleam skill](mobile/skills/gleam/SKILL.md). Use the configured apps workspace (`GLEAM_APPS_HOME` for the relay). Preserve the app ID across updates and check the exact revision before applying feedback.

## Expanding chat previews

Use the thread’s review overlay for every desktop **Expand** action. Follow `Chat.tsx` and `ChatImages.tsx`, reuse `reviewShell`, `ReviewHeader` and the `review` transition, and keep the composer and sidebars available. Preserve the preview’s state and the chat’s scroll position when returning via Chat, × or Escape. Keep inline disclosures inline. Native fullscreen can remain a separate player control.

## Testing

Run desktop tests and screenshots with `launchTestApp` from `scripts/test-app.mjs` and an isolated `GLEAM_DATA` directory. Keep windows hidden and non-activating. Leave the user's running app and profile alone. Use the fixture or an isolated Codex home for interactions.

## iPhone changes

- Read [the iPhone build guide](ios/README.md#choose-what-to-update) before installing. Preserve the existing team, bundle ID and pairing. Never uninstall a real user's app to fix a build or connection problem.
- Use the [isolated walkthrough](ios/README.md#test) for chat, app and delivery tests. Keep test messages off the live relay. Run one walkthrough at a time because the fixture shares a port and mutable state.
- For changes to chat destinations or delivery, check both the Swift sender and the Mac relay. Verify which checkout the running relay uses. A phone install alone leaves the running relay unchanged.
