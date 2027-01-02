# Working on Gleam

Read [the architecture](ARCHITECTURE.md) before changing routing, delivery, installation or app runtimes. Keep machine-specific paths, device names, credentials and personal apps outside the repo.

For mini apps and reviews, follow the [bundled Gleam skill](mobile/skills/gleam/SKILL.md). Use the configured apps workspace (`GLEAM_APPS_HOME` for the relay). Preserve the app ID across updates and check the exact revision before applying feedback.

## Shared data

Route shared agent state through [the Fate graph](agent/workspace.ts). Normalize provider and desktop companion input, apply a mutation, then select the view for React or the encrypted phone response. Keep Swift responsible for rendering, local caches, drafts and offline delivery. Follow the [data flow and consistency rules](ARCHITECTURE.md#shared-conversation-state) and test both connected and standalone relay paths.

## Expanding chat previews

Use the thread’s review overlay for every desktop **Expand** action. Follow `Chat.tsx` and `ChatImages.tsx`, reuse `reviewShell`, `ReviewHeader` and the `review` transition, and keep the composer and sidebars available. Preserve the preview’s state and the chat’s scroll position when returning via Chat, × or Escape. Keep inline disclosures inline. Native fullscreen can remain a separate player control.

## Testing

Start with the narrowest check that reproduces the failure. Use `vp test run <file>` for Vitest, `node --test mobile/test/<file>.test.mjs` for relay behavior and `vp run build && node scripts/<suite>.mjs` for one desktop journey. Run `vp run verify` for the combined local checks. The website, hosted runner, packed CLI and simulator walkthrough have separate checks.

Assert user-visible results or durable state. Synchronize on events and observable conditions with bounded waits. Keep each desktop suite independent so it can run alongside the others.

Run desktop tests and screenshots with `launchTestApp` from `scripts/test-app.mjs` and an isolated `GLEAM_DATA` directory. Keep windows hidden and non-activating. Leave the user's running app and profile alone. Use the fixture or an isolated Codex home for interactions.

## iPhone changes

- Keep the durable SQLite outbox separate from the disposable chat cache. Commit related changes together and test upgrades and rollback with `bash ios/tests/store.sh`.
- Read [the iPhone build guide](ios/README.md#choose-what-to-update) before installing. Preserve the existing team, bundle ID and pairing. Never uninstall a real user's app to fix a build or connection problem.
- Use the [isolated walkthrough](ios/README.md#test) for chat, app and delivery tests. Keep test messages off the live relay. Run one walkthrough at a time because the fixture shares a port and mutable state.
- For changes to chat destinations or delivery, check both the Swift sender and the Mac relay. Verify which checkout the running relay uses. A phone install alone leaves the running relay unchanged.
