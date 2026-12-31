# How Gleam fits together

Gleam lets someone review work on a phone, go offline and continue the same Codex conversation later. A Mac running Codex owns the checkout and executes the work. The phone and the Mac can connect to the host at different times.

## Follow a review

1. A user asks for a mockup in a Codex thread. The agent previews the artifact locally. When asked to publish, the CLI uploads a revision and registers its route back to the originating thread.
2. The phone downloads the revision. Choices and comments stay in a local draft until the user sends them. Opening or preloading an artifact must never trigger a turn.
3. Sending freezes the submission against that revision. The phone can queue it offline. A host receipt means the host saved it. The relay may still be offline.
4. The Mac relay delivers the submission to the registered thread or the destination the user chose. The agent reads the exact receipt and revision and flags conflicts with newer work before editing. Feedback alone grants no permission to release or deploy.

Keep these states distinct in the UI and in tests. A retry after a lost connection must not start a second turn. Approvals, interrupts and edits to live app data require a connection because they depend on current state.

## Who owns what

- **Codex** owns conversation history and execution. Preserve thread IDs across clients. Sidebar organization can change without changing the checkout. Respect the single writer for a thread.
- **The Mac desktop client** can run independently. It renders interactive replies in isolated frames without access to the desktop bridge.
- **The relay** connects the paired phone to local Codex and its projects. Run one relay per agent. Keep local thread routing and project access on the Mac.
- **The host** stores the catalog, revisions, receipts and queued messages. Chat payloads are sealed between paired endpoints. The host can read published artifacts, review data and routing metadata. Choose a host you trust.
- **The iPhone shell** owns navigation, chats, pairing, downloads, drafts and delivery. Scope local state to the host and paired agent. Keep personal apps, content and credentials out of the binary.

## Prompt handoff

For existing Codex and Claude threads, the primary Mac relay and desktop share `prompts.sqlite` in the Gleam profile. The phone uses the sealed chat channel. A draft edit never starts a turn. The row holds only the latest Markdown text and an opaque revision. Attachments and local reference objects stay on their originating device.

## Delivery and recovery

Codex owns compatible follow-ups through `thread/queue`. A queue entry inherits the current writer’s settings. Keep follow-ups that require separate context or changed settings local, along with later messages behind them. Preserve Claude’s separate delivery path. Only show previews of desktop submissions on iPhone. The phone retains its own offline receipts.

The desktop assigns a client ID before sending. On reconnect, check the shared queue first and then full turns, including steers. A client ID correlates a receipt but does not make a write safe to repeat. Never retry a timed-out mutation automatically. Only remove a queued message for editing or steering after Codex confirms its deletion.

Resolve a nested approval to the root conversation for display. The original request, agent thread and connection still own the reply. A timeout expires one RPC. Only a disconnected owner invalidates all its outstanding approvals.

Writes compare against the revision the editor saw. The editor keeps its pending write ID across retries. A send retires the base and in-flight IDs, including when delivery races a final save. An empty row still has a revision. Keep retired IDs across restarts so late receipts cannot erase newer text and disconnected clients cannot replay consumed writes. A conflicting edit stays recoverable locally.

## Local Claude Code sessions

The desktop client routes `claude:<session UUID>` to a separate local host over a private Unix socket. Only a new chat can choose its provider. Codex remains responsible for its own IDs. The renderer receives the same thread, item, request and event shapes from both providers.

- The host keeps one CLI process per live Claude session. Opening a transcript is a read. The first send starts or resumes the installed CLI with the bundled skills. Pending questions and active turns survive closing the desktop window or quitting Gleam while the host stays alive. A machine restart ends those processes.
- Claude Code owns the transcript. The SDK's filesystem helpers read, fork and manage it. The host keeps project assignments, model choices, draft chat metadata, read revisions, history visibility and phone receipts in `Claude/state.sqlite` in the Gleam profile. Message search uses the same local index as Codex.
- A paired primary Mac relay can attach to an existing socket. It checks the selected thread against the visible catalog and forwards a limited set of chat actions. A phone send reserves its receipt before writing to the CLI. Retrying an accepted receipt returns its original turn. An uncertain write is never silently replayed.
- Claude permission requests use the CLI's manual mode. The host maps recognized tool prompts and questions to Gleam cards, rejects unsupported requests and keeps raw tool inputs and control frames out of the renderer.

## Desktop search

Codex owns the history. Search runs on demand, without startup or periodic scans. It must never start or steer a turn. Gleam reads the thread catalog through `thread/list` and pages through changed histories with `thread/turns/list`. A separate read-only client requests turn summaries with deferred images. Background reads are sequential and yield between pages. A failure on that connection must never disconnect live turns or replay a submission. Each completed thread replaces its cached messages in a transaction. Completion and title events mark chats for refresh on the next search. A full scan reconciles external changes and only prunes missing threads after both the active and archived catalogs finish.

The SQLite FTS5 worker runs outside the renderer. Its disposable database is scoped by Gleam profile and Codex home. It stores prompts and final answers in plain text, excluding activities, reasoning and commentary. An in-memory catalog gates result visibility on every launch. Never expose database paths, arbitrary SQL or the full cache over IPC. A selected excerpt carries the Codex item ID so navigation can fetch older pages using the normal history path.

## Device trust

Each new pairing has a separate messaging key in the Mac and iPhone Keychains. Xcode provisions a device directly. For a QR invitation the phone generates random credentials and encrypts its claim with the one-time secret in the link. The host receives an invitation identifier, ciphertext and, after confirmation, the hash of a bearer token. Only accept a claim after comparing the displayed code.

The catalog enforces device access on HTTP requests. The relay independently verifies encrypted commands against currently authorized keys, including the destination of review submissions. Review content remains visible to the host. Treat it as untrusted input. Key removal blocks future delivery, including undelivered queued messages. One relay serves multiple phones and seals the thread directory for each.

Upgrade the catalog, CLI, relay and phone together. Existing shared credentials are still supported for compatibility. The device list only manages new individual pairings. Rotating legacy credentials is a separate operation.

## Preparing for sharing

Follow the [sharing implementation plan](SHARING.md) for invitations, app updates, revocation, shared records and independent agents.

Pairing another phone gives it access to the same person’s library and Codex conversations. Keep the ordinary setup personal. The host now has internal building blocks for separate identities, but inviting a family member is still future work.

- A device token resolves to one agent, its identity and its private space. The host assigns these bindings. The original owner keeps the existing database keys, receipts, device credentials and offline directories. Schema version 1 backfills the bindings in a transaction. Upgrade all writers before adding another agent. An older server cannot safely read a database with multiple identities.
- An application can have independent installations. The trusted operator can grant membership in a shared space and install a pinned web or native snapshot into a recipient’s library. The copy has a separate install ID, archive state and private storage. It excludes server bindings, thread routes and feedback. Inspect bundled content before copying because public assets can contain personal data.
- Revoking membership blocks future reads through the catalog. Offline copies can survive revocation. The next successful refresh removes the item from the library. Do not promise remote deletion.
- Version 1 of the app manifest supports only private data. Web apps can read installation metadata with `gleamInstallation()` from the Fate adapter. This is a local storage hint. The host authorizes every read using the paired device. Shared records and authenticated per-user upstream calls are deferred.
- Relay sockets, pending work, delivery receipts, chat caches and thread directories belong to an agent. A second relay requires separate Codex and apps directories. Run each untrusted principal in a separate OS account or machine. Separate folders alone cannot sandbox a Codex process.

The internal `scope` job is for trusted operators and fixtures. It supports `agent`, `grant`, `install` and `revoke`. The publish credential and SSH account remain host administrators. Never distribute them to other members. Use `GLEAM_AGENT` to select a provisioned profile. Secondary Void relays use their own `GLEAM_AGENT_TOKEN` with an `r1_` prefix and 32 random bytes encoded as hex. Only its SHA-256 digest belongs in the agent record. Secondary relays run in the foreground. The phone retains one active pairing per origin.

## Choosing a runtime

Keep system interactions in SwiftUI. Use WebKit for self-contained reports, mockups and web apps. Use the JavaScriptCore React renderer when an app benefits from the supported SwiftUI controls. Avoid adding a second runtime such as Hermes. A new native capability needs a host build and an explicit permission boundary. A new app using existing controls should ship independently.

Start data-backed apps with `vp create fate` and use Void for simpler apps. Package an offline entry point, persist edits and cache the last successful response. After first render, prepare up to five downloaded apps, pinned first. Preloading must leave unread state alone. Open cached content immediately and apply updates away from the active view so a refresh cannot interrupt an edit.

## Hosting and installation

Target an existing Void platform. Keep the private SQLite and Myflare path usable. Gleam deploys its own app and connects to the platform the operator supplies. It does not provision the platform.

Keep Cloudflare Access sessions separate from pairing and publishing credentials. Route supported read-only API calls through the host using the installed revision and its bound upstream. Use `callApp` on Void. Never expose host credentials to mini apps.

Keep the CLI, Homebrew desktop cask, Xcode phone build, hosting and skills independently updatable. Desktop-only setup should work without Xcode or a hosting toolchain. Preserve existing signing identities, pairing state and user-managed skills across upgrades.

## Future work

- Test a clean install and upgrade on a hosted Void platform, including Access expiry, relay reconnects and bound app calls.
- Test first-run setup on a second Mac with a different Apple Account and improve recovery from interrupted installs.
- Exercise offline delivery across restarts and app updates. Improve background refresh without depending on immediate delivery.
- Extend the native renderer when a real app needs another control. Keep optional integrations such as [read-only HealthKit](ios/GleamHealth/README.md) opt-in and isolated.

See the [setup and hosting guide](mobile/README.md), [iPhone runtime](ios/README.md), [mini app skill](mobile/skills/gleam/SKILL.md) and [release checklist](RELEASING.md).
