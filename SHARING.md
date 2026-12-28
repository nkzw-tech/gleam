# Sharing in Gleam

**Start with one person sending another a working, offline app.** The recipient gets a private installation on the same host and can use it without a Codex account. The sender keeps their data and conversations private. Later, either person can opt into shared records or connect their own agent.

This is an implementation plan. The [current architecture](ARCHITECTURE.md#preparing-for-sharing) describes what works today. Ordinary device pairing still grants access to the existing person's library and conversations. Never use it as a family invitation.

## Where to resume

Start in [the catalog](mobile/catalog.mjs) and [its integration tests](mobile/test/gl.test.mjs). Write a failing test for an invited reader with **no agent** who accepts one of two apps in the same space. Give both people a private app with the same slug. Verify the reader can fetch only the accepted revision, cannot reach chat, and loses access to that revision after revocation. Repeat against [local Void workers](mobile/test/void.test.mjs) before building the UI.

Today the host maps a phone to an agent, then derives identity and space. The internal `scope` operations can provision a profile, grant membership, copy a web or native snapshot and revoke membership. This is a useful fixture. It assumes an agent exists, treats membership as the access check and has no recipient acceptance step. Keep these operations behind operator credentials.

## Decisions to preserve

- Keep personal setup unchanged. No family settings, account picker or extra questions until someone shares or accepts an invitation.
- One host can serve several people. The host operator is trusted with stored artifacts, feedback and metadata. Sharing does not promise confidentiality from the operator.
- Separate the rights to run an app, read or change records, publish a revision and operate an agent. None implies another. Membership alone must never reveal every app in a space.
- Keep app code, installation state and datasets separate. A shared revision can run against independent stores. Removing a pin or archiving a local installation must never revoke someone else's grant.
- Start within one host. The recipient needs a signed Gleam shell and network access to the host. Tailnet membership or Cloudflare Access only establishes reachability. Each person uses their own credentials. Never forward the sender's Access session, SSH access, publish token or relay secret.
- Treat shared code as untrusted, even within a family. Limit the first release to approved self-contained bundles. No upstream, external network, live data bridge, agent actions or sensitive native capabilities by default.

## Delivery order

### 1. Make a reader independent of Codex

Extend the schema in a new version. Keep the existing private catalog and receipt formats readable. The names below describe logical records, not a required table layout.

| Record                  | Required behavior                                                                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Identity and device     | Bind each credential to one immutable identity. Store optional agent permissions separately. A device can be revoked without deleting its owner. |
| Space and membership    | Give every identity a private space. A shared space has an owner and explicit members. Only the owner manages access initially.                  |
| Application and release | Keep a stable application ID across renames and updates. Record the publisher, immutable revision, bundle digest and declared permissions.       |
| Grant                   | Bind the recipient, space, app, allowed revision and rights. Track revocation and a generation so stale offline requests cannot revive access.   |
| Installation            | Give each accepted copy an opaque stable ID, recipient, grant, installed revision and private dataset. A display slug is only an alias.          |
| Agent                   | Associate a separately authenticated relay with a principal. Check device permission for every agent action. A reader has none.                  |

- [ ] Derive the principal once from the authenticated credential in both transports. Reject caller-supplied identity or role overrides. Check rights on catalog, archive, individual assets, old revisions, API proxy, submissions, delivery status, chat, directory and live data paths.
- [ ] Give readers a library without chat, agent controls or an outbox that can address the publisher. Enforce this on the server even if an older client sends requests directly.
- [ ] Preserve primary storage keys. Migrate existing secondary bindings by looking up their agent's identity. Use host, identity and installation for new app storage. Keep chat history scoped to its agent. Reassigning a display name must never expose old data.
- [ ] Return supported protocol and manifest versions. Reject unknown permissions and incompatible clients before writing caches. Keep legacy credentials limited to the original owner.

**Exit check:** Two identities, two private spaces, a shared space and two independent agents can coexist. A third identity with no relay can read a granted app. A request with a guessed slug, revision, receipt, thread or installation ID cannot cross a boundary.

### 2. Invite someone to one app

Start with the desktop owner and an iPhone recipient. Reuse the QR presentation and confirmation patterns from [device pairing](mobile/devices.mjs) and [ConnectMac](ios/Gleam/Shell/ConnectMac.swift). Use a distinct invitation purpose, protocol and handler. A share link must never enter the device-pairing flow.

1. The owner chooses **Share app** and sees the exact revision, included files and capabilities. Explain that bundled content travels with the app. Exclude personal covers, runtime caches, drafts, review seeds, feedback, thread IDs, credentials and server aliases. Block unsupported bundles instead of silently breaking them.
2. Create a short-lived, single-use invitation bound to the grant proposal. Present a QR code and copyable link. Keep secrets out of request URLs, logs, analytics and link previews. Opening a preview cannot claim an invitation.
3. The recipient signs into the host's network gateway independently. Show the host, sender, app, requested permissions and **Use with my own data**. Allow decline without creating an installation. Never run or preload the bundle before consent.
4. Resolve an existing identity or create a new reader after confirmation. Compare a short code on both devices for first contact. Require sender approval of the claimed recipient. If the phone already belongs to another account on this host, stop and offer an explicit account transition. Preserve pending edits.
5. Atomically consume the invitation, create the grant and installation, and return a receipt. Retrying after a lost response returns the same installation to the same claimant. Reject competing claims. Allow the owner to cancel before completion.
6. Download, verify and activate the pinned revision. Show it in the recipient's library with their own pin, archive and unread state. The app should reopen offline.

- [ ] Add authenticated create, claim, approve, accept, cancel and status operations. Rate-limit claims and expire unused records. Keep the host operator's internal `scope` job inaccessible to phones.
- [ ] Offer equivalent CLI operations for headless owners. Redact secrets in normal output and require an explicit action to reveal an invitation.
- [ ] Handle expired links, a wrong host, missing network access, approval races, duplicate taps, interrupted downloads and low storage. Keep a retry on the affected item.

**Exit check:** A recipient can open a shared app in airplane mode without ever seeing the sender's other apps, conversations or data. A second scan cannot enroll a different device.

### 3. Manage access and updates

- [ ] On desktop, list recipients, installed or offered revisions and outstanding invitations per app. Allow cancellation, per-app revocation and removal from a space. On iPhone, allow leaving a share, exporting personal data and deleting a local copy.
- [ ] Initially offer updates explicitly. Show permission changes before acceptance. Keep the previous working bundle until verification and any storage migration succeed. Allow rollback only to a still-authorized, data-compatible revision.
- [ ] Recheck grants at download, activation, refresh, foregrounding and before every queued operation. On revocation, stop new server reads immediately. On reconnect, close running and preloaded views, remove cached code, previews and search entries, and quarantine pending writes. Preserve recipient-owned data for export under an explicit retention policy.
- [ ] Distinguish an offline host from a confirmed revocation. A disconnected phone may retain a downloaded copy. Do not promise remote erasure. A fresh grant must not replay old mutations or resurrect an earlier installation implicitly.
- [ ] Add an owner-visible history of grant, acceptance, update and revocation events. Exclude message bodies, record contents and invitation secrets.

**First release boundary:** Ship private snapshot sharing only after these three stages pass on both hosts and a real pair of isolated test devices. Keep agent creation and shared records independently gated.

### 4. Opt into shared records

Use a small shared checklist as the reference app. Two people should see the same checked items while keeping their own appearance, local drafts and notifications.

- [ ] Extend the manifest beyond today's private-only version. Declare which collections support sharing. Default each new installation to private storage. Start a separate empty shared dataset unless the owner previews and confirms an explicit copy.
- [ ] Add dataset-specific read and edit grants. Verify identity, installation, dataset and current grant generation on each operation. Derive these on the server. Metadata from [the Fate adapter](mobile/fate.mjs) is a persistence hint and cannot authorize access.
- [ ] Keep Fate's persisted client cache per identity and dataset. Use Void for authoritative records and an equivalent local implementation. Route only declared operations to apps. Never expose host credentials to JavaScript.
- [ ] Queue mutations with stable IDs, base versions and the grant generation. Deduplicate retries, retain deletion markers and expose conflicts on concurrent edits to the same field. Merge independent changes. Reject revoked or stale writes before applying them.
- [ ] Define leave, export, deletion and ownership transfer before enabling shared writes. Block deletion of the last owner until they transfer or explicitly close the dataset.

**Exit check:** Two phones edit offline and reconnect in either order. Retries apply once. A reader cannot write. Removing an editor while offline prevents their queued changes from landing. Switching back to private mode never copies the other person's records automatically.

### 5. Let each person build apps

This can follow private sharing independently of shared records. Start with a second Mac or isolated OS account managed by the recipient. Avoid automatically provisioning arbitrary code execution on the host.

- [ ] Connect the recipient's own Codex account, checkout, credentials and relay. Require an actual isolation boundary for unrelated users. Separate directories and environment variables alone do not provide it.
- [ ] Replace broad management access for creators with scoped publishing rights, deployment bindings, secret storage and quotas. A creator cannot administer the host, deploy over another app, enumerate other projects or access another person's tools.
- [ ] Bind chat, approvals, interrupts, delivery receipts, app data requests and thread selection to the authorized agent. Disable fallback to the original desktop, project list, home directory or legacy key. Disconnecting one relay must leave the other running.
- [ ] Offer **Make my own copy** only when source redistribution is allowed. Create a new app ID, private workspace and conversation. A downloaded bundle alone is not a source checkout. Requests to change the original go to its owner for explicit review.
- [ ] Require separate consent for native capabilities per identity, installation and device. Never inherit the publisher's permissions. Keep private health data and other sensitive records out of agent context and shared datasets by default.

**Exit check:** Two creators publish identically named apps and use concurrent chats. Disconnect, rotate credentials and revoke one agent. The other person's sessions and deployments remain intact. A reader cannot start work on either agent.

## Validation and rollout

| Area                          | Start here                                                                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Storage, grants and migration | [Catalog](mobile/catalog.mjs), [catalog tests](mobile/test/gl.test.mjs)                                                                                        |
| Local and Void authorization  | [Phone API](mobile/phone.mjs), [local server](mobile/server.mjs), [Durable Object](mobile/durable-objects/catalog.ts), [Void tests](mobile/test/void.test.mjs) |
| Identity and pairing          | [Device tests](mobile/test/devices.test.mjs), [Keychain bindings](ios/Gleam/Pairing.swift)                                                                     |
| Delivery and live data        | [Relay tests](mobile/test/relay.test.mjs), [chat tests](mobile/test/chat.test.mjs), [app data tests](mobile/test/app-data.test.mjs)                            |
| Offline behavior              | [Store](ios/Gleam/Store/GleamStore.swift), [prepared apps](ios/Gleam/Shell/AppPool.swift), [Swift smoke tests](ios/tests/StoreSmoke.swift)                     |

Run `vp run verify:mobile`, `vp check` and `vp test run`. Build the packaged phone shell with `bash scripts/check-package.sh --ios`. Follow the [isolated iPhone walkthrough](ios/README.md#test). Use synthetic credentials, conversations and files. Keep test traffic off live agents.

Before enabling each stage, exercise clean setup, upgrade with unsent drafts, interrupted migration, repeated startup and recovery from a pre-upgrade fixture. Upgrade server readers and writers before exposing new actions. If a rollout fails, disable new grants and writes while retaining revocation checks. Never point a legacy binary at a multi-identity database. Rehearse restore in isolation and reconcile revocations before reconnecting clients.

Keep public discovery, cross-host federation, simultaneous document editing and automatic multi-user agent provisioning outside this plan. Revisit them only after the private sharing flow has real users.
