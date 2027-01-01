# How Gleam fits together

Gleam lets someone review work on a phone, go offline and continue the same conversation later. The machine running Codex or Claude Code owns the checkout and executes the work. The phone and the Mac can connect to the host at different times.

## Follow a review

1. The agent links a standalone report or mockup in the conversation. The relay gives the phone a thread-scoped preview handle. Opening it downloads the file without starting a turn or creating an app.
2. The phone keeps choices by thread, preview and file version. The relay synchronizes them with the original decisions file on the Mac. Sending feedback is an ordinary encrypted chat message.
3. **Add to Apps** asks the Mac to verify the displayed revision and publish a web app snapshot. The catalog contains only web and native apps. The paired Mac maps an app revision to its conversation and sends the mapping in the encrypted directory.
4. Opening the installed snapshot uses the same preview sandbox and choices. Editing the original HTML requires adding the new revision explicitly. The app keeps its identity across revisions.

Keep these states distinct in the UI and in tests. A retry after a lost connection must not start a second turn. Approvals, interrupts and edits to live app data require a connection because they depend on current state.

## Who owns what

- **Codex and Claude Code** own conversation history and execution for their respective threads. Preserve thread IDs across clients. Sidebar organization can change without changing the checkout. Respect the single writer for a thread.
- **The Mac desktop client** can run independently. It renders interactive replies in isolated frames without access to the desktop bridge.
- **The relay** connects the paired phone to the local providers and their projects. Run one relay per agent. Keep local thread routing and project access on the Mac.
- **The host** stores the catalog, revisions, receipts and queued messages. Chat payloads are sealed between paired endpoints. The host can read published app bundles, including HTML explicitly added to Apps. Choose a host you trust.
- **The iPhone shell** owns navigation, chats, pairing, downloads, drafts and delivery. Scope local state to the host and paired agent. Keep personal apps, content and credentials out of the binary.

## Workspace routing

Keep local identifiers unchanged. Additional machines get a stable pairing UUID. Scope thread, parent, project, subagent and approval IDs at the transport boundary in `agent/machines.ts`. Only strip a scope after selecting its owner. Never retry on a different machine or translate a remote path to a local one. A project link groups sidebar entries only. New chats must use the selected checkout’s original project ID and folders.

The CLI worker runs over authenticated SSH stdio. It uses that account’s Codex and Claude Code adapters. The pairing code authorizes one connection registration. It does not replace SSH authentication. Store the resulting key only in the private connection registry. The renderer receives a public workspace view. With an empty registry there are no connections or polling timers.

Electron and the paired Mac relay each run a `MachineHub`. Electron merges scoped summaries through the Fate workspace mutation. The relay applies phone access to the directory and every request before passing data over the existing encrypted channel. A read-only device cannot gain control through a workspace grant. Treat the desktop summary cache as disposable. Keep drafts and the phone outbox separate. A reconnect can repeat reads, never an unacknowledged write.

A phone can instead pair with each relay directly. The connection identity includes the host and relay agent ID. Keep keys, subscriptions, offline state, SQLite data and outboxes separate even when two machines return the same thread ID. Share a persistent random `workspaceID` between the account’s SSH worker and personal relay. Group by that identifier only for navigation. Prefer a reachable direct relay, then an authorized forwarding route. Keep opaque route IDs for requests and never replay pending messages on another connection. The `relayOnline` field describes transport availability separately from the cached encrypted directory. Send every operation through the selected thread’s store. A failed relay must not prevent access to another relay. A shared Void host can mint a relay credential scoped to one agent via `gleam relay register`. It may publish a standalone HTML snapshot into that agent’s private library. It does not grant catalog administration.

For forwarded chats, send verified attachment manifests across SSH and resolve files on the recipient before submitting to the provider. Never forward a sender’s filesystem path as an image. The desktop note picker uses the paired workspace root and its owner’s `~/Notes` directory. Scope recovery drafts to the machine and use versioned saves. The worker authorizes HTML by thread and review root. Keep previews isolated from the desktop bridge and route conditional feedback writes back to that worker. A read-only phone cannot submit choices or install snapshots. On explicit installation, verify the preview version on the owner and send the source over the existing authenticated channel. The gateway binds the preview handle to its scoped thread, publishes the verified bytes and records the revision in its local routes database. Only exact revision matches can supply app context on a forwarded turn.

## Shared conversation state

`agent/protocol.ts` describes provider capabilities, operations and events. The Codex adapter and the Mac relay use the same mapping for lifecycle changes, waiting states and activity. A Claude session uses the same event types. Check capabilities before offering an operation. A waiting flag can explain why a turn has paused, but only the connection that owns the request can answer it.

Desktop and the relay each instantiate the same headless Fate graph in `agent/workspace.ts`. Provider history remains authoritative. Both clients apply the same streaming mutation and select directory summaries, timelines, pending requests and account limits independently. A token arriving in one thread leaves the sidebar and other conversations unchanged.

For data shared across clients, normalize provider events and desktop companion snapshots at the boundary. Apply them through a Fate mutation and read the resulting view for both React and the encrypted phone payloads. Keep one source per agent. A complete snapshot replaces missing values, while a partial event preserves fields it omits. Invalidate pending reads when the source changes. For example, the usage rings and the in-chat limit notice both read `AccountLimits` even when the desktop already fetched the values.

Within a chat, match items by both turn and item ID. A provider may reuse an item ID in another turn. Prefer a live reply over history only when it extends the same text. Match queued submissions to user messages by client ID. A missing read receipt leaves the device's local read state in effect.

On desktop, `src/workspace.ts` binds the views to React. An open chat selects its summary, timeline and live reply together so a received message and the removal of its pending copy paint together. The first chunk places the reply in the timeline. Further chunks update only the live reply. An interrupted turn keeps the partial text until provider history replaces it. `src/timeline.ts` batches text by thread and flushes it before final events. `src/storage.ts` restores local preferences and unsent work.

The relay runs without Electron. `mobile/relay.mjs` reads the directory view and `mobile/chat.mjs` selects authorized chat pages. One replaceable page selection keeps device-specific data and older pages separate from live replies. Only the current page merges matching live text. Swift reads serialized snapshots and updates over the encrypted relay and keeps its native cache, offline outbox and rendering. Older peers can still exchange the original fields. `scripts/pack-agent.mjs` bundles the shared runtime for the CLI and runner.

### What the iPhone keeps

SwiftUI observes `GleamStore` and the open `ChatTimeline`. Fate runs on the relay. The phone decodes encrypted views into native Swift values and scopes files to the host and paired agent. Treat local data according to its owner.

- [GleamDatabase](ios/Gleam/Store/GleamDatabase.swift) stores the library, projects, conversations, drafts and delivery receipts in `gleam.sqlite`. Save the frozen request body, encrypted envelope and submission ID before sending. Commit the acknowledgement, history and related library changes together. Preserve newer edits and reconcile remote draft revisions by receipt or draft token.
- [PromptFile](ios/Gleam/Store/Uploads.swift) keeps attachment bytes in the phone’s uploads directory for drafts and local history. The frozen outbox stores only a manifest for each file. Before submitting a message, the phone resumes missing 64 KiB chunks over the encrypted chat connection. [The relay](mobile/uploads.mjs) stores files by agent and pairing, verifies the size and SHA-256 digest and supplies supported images as agent inputs. Videos and other files reach the agent as links to local copies.
- [ChatCache](ios/Gleam/Store/ChatCache.swift) writes message rows and the corresponding pagination cursor in one transaction in `chats/history.sqlite`. This cache has a separate serial queue, complete file protection and no backups. Losing it must never lose an unsent message. A late read must never replace a fresh page.
- Both databases use system SQLite with write-ahead logging. Version the schema with `user_version`. Import the previous library and feedback files in the initial transaction. Migrate older chat pages when their thread opens. Leave the original files untouched during this rollout. Once imported, SQLite takes precedence.
- Keep account limits in memory. The directory and open chat refresh independently, so their snapshots can briefly differ. Check the directory revision, page version and stream sequence. Apply an append only to the matching turn and item. Reload on a gap or mismatch.
- Store downloaded apps, images and previews as files. Keep shared agent state in Fate. A local database commit is independent of host acceptance and agent execution.

Run `bash ios/tests/store.sh` to exercise migration, rollback, draft recovery, cursor consistency and delivery retries against an isolated service.

Exercise changes with `agent/fixtures/status.json` and `agent/fixtures/failures.json` across the desktop adapter, relay and Swift store. Keep old payloads readable, verify that a live request takes precedence over a passive waiting label and check the packed CLI and runner whenever imports change.

## Agent tools and prompts

`agent/tools.ts` defines the tool schemas, turn context, argument checks and shared results. Codex registers dynamic tools when Gleam creates a thread. The desktop connection and Mac relay both handle `item/tool/call`. Claude Code uses the same handlers via its SDK-hosted MCP server over the existing control stream. No extra listener or global provider configuration is required.

Only the first turn of a new unnamed chat invites the agent to call `set_title`. Keep the first-line preview if the agent skips it. The handler is bound to that conversation and turn, accepts no target ID and yields to manual renames. Title calls are metadata and stay out of the transcript.

The host supplies the review root, read-only pins, app identity and eligible review tokens. Never accept a model-supplied thread ID or read a model-supplied feedback path. Explicit attachments stay with the message. A successful presentation produces a normal inline artifact from the provider's recorded tool result. Replaying a transcript must never execute a tool. Resolve a mockup only on successful completion of the corresponding turn, against the same thread and revision.

Send the original user text, including through Codex’s queue. Supply application context separately on direct Codex turns and via Claude’s UserPromptSubmit hook. Only successful Gleam tool results mark a review resolved or report a user blocker. Treat historical prompt wrappers and status directives as ordinary text. Start a new Gleam conversation for tools when the existing Codex thread lacks them. Before dispatch, the relay records the app ID and revision in the shared `reviews.sqlite` index, keyed by thread and Codex client message ID. The desktop can recover the app context and look up open mockups for that thread when it owns the turn. Hosted runners use the publishing CLI for artifacts. A local presentation never publishes a file.

Exercise the native protocols with `scripts/codex-loopback.mjs` and `scripts/claude-smoke.mjs`. Both use isolated test homes and local model fixtures. The Codex test covers a phone submission while the desktop owns the turn, then resumes the thread with only the relay connected.

## Standalone review discovery

The desktop and primary Mac relay share `reviews.sqlite` in the Gleam profile. Both can observe an assistant reply and register a link under an approved review root. The index stores link metadata, progress, revision-specific dismissals and per-thread checkpoints. Apollo’s sibling decisions file owns the choices. The phone receives the label and a thread-scoped handle through the existing encrypted directory.

Codex sometimes sends only activity changes to the other connection. On startup, reconnect and background completion, the clients reconcile changed chats on a separate connection. Read small pages of full turns newest first because Codex summaries omit tool calls. Defer images and retry oversized pages one turn at a time. Stop at the last processed turn and advance the checkpoint only after all intervening pages succeed. Live events can add a link immediately but cannot advance that checkpoint. Reading review history never resumes a conversation or acknowledges unread messages.

## Chat widgets

A standalone widget starts with a link in an assistant reply. The Mac relay resolves a regular `*.widget.json` file directly inside the reviews folder, then remembers the thread-bound handle for later refreshes. A phone request supplies the handle, never a path. The Mac checks thread access on the existing sealed chat channel. Refreshes and taps never start an agent turn.

The phone keeps saved snapshots and the destination chat in its paired library. WidgetKit receives only display snapshots, opaque IDs and control state through the shared Keychain group. Individual taps have independent IDs so publishing new data cannot overwrite a pending tap. The Mac writes values and receipts together beside the widget, applying each counter delta once and matching controls by key and kind. For app widgets the installed app owns that acknowledgement instead.

## Live replies

The phone subscribes to a chat snapshot, then sends a read-only listen request. When both ends opt in, the host forwards newline-delimited JSON with one sealed envelope per frame. The phone verifies the request ID, sequence, turn and item before applying updates. The relay renews short streams with a continuation ticket. A lost ticket, changed turn or missed frame triggers a fresh page. Older clients and hosts still exchange single envelopes.

The relay resolves local links on the Mac and can replace the active row when a preview arrives. The phone feeds changes to Rill and reveals new text independently of delivery timing. A streaming update never sends a message or acknowledges a pending action.

## Prompt handoff

For existing Codex and Claude threads, the primary Mac relay and desktop share `prompts.sqlite` in the Gleam profile. The phone uses the sealed chat channel. A draft edit never starts a turn. The row holds only the latest Markdown text and an opaque revision. Attachments and local reference objects stay on their originating device.

## Delivery and recovery

Codex owns compatible follow-ups through `thread/queue`. A queue entry inherits the current writer’s settings. Keep follow-ups that require separate context or changed settings local, along with later messages behind them. Preserve Claude’s separate delivery path. Only show previews of desktop submissions on iPhone. The phone retains its own offline receipts.

The desktop assigns a client ID before sending. On reconnect, check the shared queue first and then full turns, including steers. A client ID correlates a receipt but does not make a write safe to repeat. Never retry a timed-out mutation automatically. Only remove a queued message for editing or steering after Codex confirms its deletion.

The desktop and relay match Codex receipts with `codex/delivery.ts`. An explicit rejection and an uncertain write have different outcomes. A rejected receipt travels inside the sealed directory so the phone can recover the draft without overwriting newer edits. An uncertain write waits for evidence in the queue or history.

Resolve a nested approval to the root conversation for display. The original request, agent thread and connection still own the reply. A timeout expires one RPC. Only a disconnected owner invalidates all its outstanding approvals.

Writes compare against the revision the editor saw. The editor keeps its pending write ID across retries. A send retires the base and in-flight IDs, including when delivery races a final save. An empty row still has a revision. Keep retired IDs across restarts so late receipts cannot erase newer text and disconnected clients cannot replay consumed writes. A conflicting edit stays recoverable locally.

## Local Claude Code sessions

The desktop client routes `claude:<session UUID>` to a separate local host over a private Unix socket. Only a new chat can choose its provider. Codex remains responsible for its own IDs. The renderer receives the same thread, item, request and event shapes from both providers.

- The host keeps one CLI process per live Claude session. Opening a transcript is a read. The first send starts or resumes the installed CLI with the bundled skills. Pending questions and active turns survive closing the desktop window or quitting Gleam while the host stays alive. A machine restart ends those processes.
- Claude Code owns the transcript. The SDK's filesystem helpers read, fork and manage it. The host keeps project assignments, model choices, draft chat metadata, read revisions, history visibility and phone receipts in `Claude/state.sqlite` in the Gleam profile. Message search uses the same local index as Codex.
- A paired primary Mac relay can attach to an existing socket. It checks the selected thread against the visible catalog and forwards a limited set of chat actions. A phone send reserves its receipt before writing to the CLI. Retrying an accepted receipt returns its original turn. An uncertain write is never silently replayed.
- Claude uses the CLI's manual mode unless the local host's private `Claude/settings.json` explicitly selects `bypassPermissions`. Cloud runners keep manual mode. Keep the host prompt channel open in both modes for questions and any remaining CLI approvals. The host maps recognized tool prompts and questions to Gleam cards, rejects unsupported requests and keeps raw tool inputs and control frames out of the renderer.

## Code review

The desktop and paired Mac relay resolve Git roots from the chat’s working directory and project folders. They deduplicate nested paths and keep review targets, including commit ranges, scoped to the thread and checkout. Working changes and chat commits have separate groups. The paired phone requests only group labels, file counts and line totals on demand.

Both processes record commit attribution in the same local SQLite database. An overlapping chat, branch change or non-linear update prevents attribution. The checkout revision includes commit ranges, Git object IDs, modes, paths and working file content. Files beyond the diff budget use file metadata. A dismissed summary stays dismissed until the revision changes.

## Chat visuals

A linked standalone HTML file can declare `<meta name="gleam-presentation" content="inline">` in its head. Inline visuals use the natural body height with an optional initial `gleam-height` in pixels, clamped to 48–800. A `card` has an embedded preview and an expand action. A `workspace` loads on request in the thread’s review viewer. Missing or unknown modes keep the existing preview behavior. The bundled [visualize skill](mobile/skills/visualize/SKILL.md) covers when to use each mode.

Desktop and the paired relay read the same metadata from trusted review files through `agent/visual.ts`. The phone receives it alongside the existing thread-bound preview handle. Opening a preview still uses the normal download and offline cache. A presentation hint never grants access to a file.

Desktop search indexes the visual with the originating assistant reply. Find in chat on iOS searches loaded pages. The relay sends layout hints from the first 32 KiB independently of search. Opening search requests missing excerpts in batches of up to eight thread-bound handles. The protected history cache reuses text only when the file revision still matches. Older clients receive bounded excerpts with their page. Both use bounded static text, including titles and optional `gleam-search` descriptions for script-rendered figures. Indexing never runs page scripts or fetches network resources. For files over 2 MiB only the first 32 KiB are inspected. Keep metadata near the start of the head.

## Desktop search

Codex owns the history. Search runs on demand, without startup or periodic scans. It must never start or steer a turn. Gleam reads the thread catalog through `thread/list` and pages through changed histories with `thread/turns/list`. A separate read-only client requests turn summaries with deferred images. Background reads are sequential and yield between pages. A failure on that connection must never disconnect live turns or replay a submission. Each completed thread replaces its cached messages in a transaction. Completion and title events mark chats for refresh on the next search. A full scan reconciles external changes and only prunes missing threads after both the active and archived catalogs finish.

The SQLite FTS5 worker runs outside the renderer. Its disposable database is scoped by Gleam profile and Codex home. It stores prompts and final answers in plain text, excluding activities, reasoning and commentary. An in-memory catalog gates result visibility on every launch. Never expose database paths, arbitrary SQL or the full cache over IPC. A selected excerpt carries the Codex item ID so navigation can fetch older pages using the normal history path.

## Device trust

Each new pairing has a separate messaging key in the Mac and iPhone Keychains. Xcode provisions a device directly. For a QR invitation the phone generates random credentials and encrypts its claim with the one-time secret in the link. The host receives an invitation identifier, ciphertext and, after confirmation, the hash of a bearer token. Only accept a claim after comparing the displayed code.

The catalog enforces device access on HTTP requests. The relay independently verifies encrypted commands against currently authorized keys. Treat all chat and app content as untrusted input. Key removal blocks future delivery, including undelivered queued messages. One relay serves multiple phones and seals the thread directory for each.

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
