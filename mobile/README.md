# Install Gleam

On an Apple silicon Mac, install Gleam with [Homebrew](https://brew.sh/).

```sh
brew install --cask nkzw-tech/tap/gleam
```

Without Homebrew, download the Mac zip from [GitHub Releases](https://github.com/nkzw-tech/gleam/releases), unzip it and drag Gleam to Applications.

## Set up iPhone, hosting or Codex skills

Install the CLI with Node.js 26.12 or newer and npm on your Mac.

```sh
npm install -g @nkzw/gleam
gleam setup
```

Press Space to select any combination and Enter to continue. Running setup again adds components without removing existing ones.

- **Mac app** installs the signed Apple silicon app through [Homebrew](https://brew.sh) from `nkzw-tech/tap/gleam`. Use the arm64 version of Node.js.
- **iPhone or iPad app** builds with Xcode, signs with your Apple Account and pairs with the configured host. Connect an unlocked iPhone or iPad running iOS or iPadOS 26 or newer, trust the Mac and enable Developer Mode. Install the iOS 26 SDK or newer and sign in under Xcode → Settings → Accounts.
- **Hosting and relay** connects to Void or a private gateway and starts the Mac relay at login. Only pair a trusted phone. It can initiate Codex turns and respond to approvals.
- **Codex skills** links `$gleam`, `$visualize`, `$design`, `$mockup` and `$report` without replacing unrelated installations.

For just the desktop, use `gleam setup --mac`. Add `--skills` to install the skills too. These paths skip the phone and hosting toolchain. The Mac app and relay use the Codex CLI. Setup offers to install missing Codex and Cloudflare Access tools with Homebrew when needed. Run `codex login` if you haven’t signed in.

## Set up an iPhone or iPad

Select **iPhone or iPad app** and **Hosting and relay** for the first install, or run `gleam setup --ios --host`. The first run downloads the pinned hosting toolchain into a versioned directory under `~/.gleam-mobile/cli`. If you already configured a host, use `gleam setup --ios` to keep it.

Choose one host.

- **Void** connects to a platform you already operate. Pick a dedicated project. Setup asks before deploying.
- **This Mac** runs a private catalog on `127.0.0.1:5746` with the relay. Provide your existing HTTPS gateway address. For example, on a private tailnet, run `tailscale serve --bg http://127.0.0.1:5746` on the Mac and enter its HTTPS address. Keep the host awake and both devices connected. Myflare is optional for local app APIs.

The relay needs to run on the Mac where you use Codex. Use `gleam relay install`, `gleam relay status` and `gleam relay remove` to manage the login service. Run `gleam relay` to keep it in the foreground instead.

Use `gleam skills` to link the bundled skills. It preserves existing installations. Start a new Codex conversation, request a report and ask Codex to publish it to Gleam.

## Pair another device

Use the same host and Mac relay for all your iPhones and iPads. Run `gleam install ios` again and choose the next device, or pass `--device <id>`. Each device gets separate permissions. The installer keeps your signing team and app identifier.

`gleam update` updates all reachable devices installed through the CLI and skips offline devices. Use `gleam update --device <id>` to target one. Updating the app leaves pairing and permissions untouched.

Pair only your own devices. Even a read-only pairing can see your private conversations. Separate family accounts and invitations are still in development.

During installation, Xcode provisions the app directly. Choose **Read only** or **Allow control** on the Mac. A noninteractive first install defaults to read only. Pass `--mode control` to grant control explicitly. Subsequent installs reuse the same pairing for the same device and bundle.

If Gleam is already installed, open **Settings → Connections → Pair device** on the Mac or run `gleam pair` in a terminal.

1. Scan the QR code with Camera and open Gleam. Alternatively, paste the pairing link into **Apps → Settings → Connect a Mac**.
2. Check the host on the device and tap **Connect**. Sign in if the host uses Cloudflare Access.
3. Compare the code on both screens. Approve on the Mac only if the codes match. Invitations expire after two minutes and accept one claim.

To add another iPhone or iPad, choose **Pair another device** and repeat the steps with a fresh QR code. Each device has its own access level.

Read-only devices can read apps and conversations. Control lets the device start turns and answer approval requests with the permissions of the Codex account on the Mac. Check that account’s sandbox and approval settings before granting control.

Edit the name in **Connections** and press Enter to save it on the Mac. You can also change access or disconnect a device. The CLI equivalents are

```sh
gleam devices
gleam devices <id> --name "Travel iPad"
gleam devices <id> --mode read
gleam devices <id> --mode control
gleam unpair <id>
```

Disconnecting blocks new commands locally. If the catalog is offline, retry the disconnect when it reconnects to invalidate its token. Disconnecting cannot recall an action already handed to Codex or erase downloaded data on the phone.

### Connect another Mac directly

Each Mac can run a relay and pair directly with your phone. The selected Mac and its host need to be online. Your first Mac can sleep. Each machine uses its own Codex and Claude accounts, files, drafts and device permissions.

For independent private gateways, pair each Mac at its own HTTPS origin. For one shared Void host, update the CLI on both Macs and redeploy the host from the original Mac with `gleam setup --host`. If the project uses Cloudflare Access, run `gleam login --origin https://your-host.example` on the new Mac first.

On the original Mac, replace `studio` with a unique machine name and the SSH alias with your trusted destination. The pipe carries a private relay credential. Keep it out of logs and messages.

```sh
gleam relay register studio | ssh studio gleam relay join
```

On the new Mac, run these commands from the account that owns the checkouts. Use `gleam relay` in the foreground instead of `gleam relay install` if you prefer.

```sh
gleam relay install
gleam pair
```

Compare the codes and approve on the new Mac. Gleam recognizes the same machine across direct and forwarded connections. It prefers the direct relay and can use an available forwarded connection when the direct relay goes offline. Existing drafts and pending sends stay on their original connection. Update both relays and the phone so they can identify matching workspaces.

**Add to Apps** saves the displayed HTML revision in the active connection’s private library. A directly paired Mac can publish chat previews to its own library even while the original Mac sleeps. Forwarded previews go into the forwarding Mac’s library. **Chat with app** routes follow-ups to the source thread. Keep managing the host and publishing general app bundles from the original Mac.

## Signing and updates

Run `gleam install ios` to repeat the build and pairing step. Xcode handles development signing. If no team appears, create an Apple Development certificate in Xcode and supply `--team YOURTEAMID`. The installer can also take `--device` with an identifier from `xcrun devicectl list devices`. Your signing key stays on your Mac. The CLI saves the team, device and unique app identifier locally.

A [free Personal Team](https://developer.apple.com/support/compare-memberships/) requires reinstalling after seven days. Use `gleam update` with the phone connected to re-sign. To upgrade Gleam, run `npm install -g @nkzw/gleam` followed by `gleam update`. Gleam upgrades its managed Mac cask through Homebrew, refreshes linked skills and the managed relay, and rebuilds installed apps on reachable devices. It asks before redeploying a Void host. It leaves independently installed tools and the npm CLI itself alone. Keep `~/.gleam-mobile` backed up and do not delete the installed app between builds.

## Connect to Void

Use an existing [Void platform](https://void.cloud/guide/platform/installation/first-deployment) with SQLite Durable Objects, R2, WebSockets and app calls. You'll need permission to deploy a dedicated project. Setup uses the Void CLI for sign-in and project selection. It never installs or administers a platform.

On your Mac, run `gleam setup --host` and choose **Existing Void platform**. The catalog runs on the platform and the relay starts on your Mac at login.

Enter the platform API URL, select or create a dedicated Gleam project and confirm its public HTTPS address. Setup writes three role-specific secrets through stdin and deploys Gleam. For a pre-existing project you can also use

```sh
gleam setup --host --platform https://platform.example.com --project gleam \
  --origin https://gleam.apps.example.com --yes
```

Use an app hostname you control. The phone and relay send bearer credentials directly to it.

The CLI stores `platform.local.json` under `~/.gleam-mobile/cli`. Keep the private directory under `~/.gleam-mobile/void/` backed up. It holds the service tokens, phone messaging key and local conversation bindings. Rerunning setup reuses these credentials. Setup keeps this configuration tied to one platform.

## Cloudflare Access

The platform API, Gleam and the mini apps can each be protected. Keep the platform’s existing [Zero Trust policies](https://void.cloud/guide/platform/administration/zero-trust). Void handles its own platform login during setup and deploy.

Install `cloudflared` and run `gleam login` on the publishing Mac for the **Gleam app hostname**. The CLI and relay share that origin’s session through Keychain. Interactive publishing can prompt on an Access challenge. For Codex or a background relay, renew the session with `gleam login` in a terminal. The relay reconnects automatically. A headless publisher can read an origin-specific `CF_ACCESS_TOKEN` from Void’s `VOID_ACCESS_CREDENTIALS` JSON. Service credentials work only with an Access policy that accepts machines. Void’s protected projects require a human session.

On iPhone, tap **Sign in to Cloudflare Access** when prompted. The sign-in browser is separate from your mini apps. If your identity provider blocks embedded browsers, sign in on your Mac and run `gleam pair "$device" --access` to copy your current Gleam user session to the paired phone. This is opt-in and the session still expires. Renew on the phone or repeat pairing.

Gleam keeps the device, publishing and relay credentials separate from Access. [Void app calls](https://void.cloud/guide/calling-another-app) carry the verified user identity for supported requests. Mini apps never receive the phone’s credentials or raw Access session.

## Pair and run

Run `gleam install ios` to install and pair. Run the relay as the user who runs Codex.

```sh
mkdir -p "$HOME/Projects/apps"
GLEAM_APPS_HOME="$HOME/Projects/apps" gleam relay
```

The relay stays in the foreground and reconnects after interruptions. Stop it with Control-C. Only run one relay per host. It needs an authenticated Codex CLI and local access to your projects. The configured apps directory becomes the workspace for new app conversations.

The Mac and phone share the chat key. The Worker stores sealed thread directories and messages. App bundles and covers are accessible to the host. Publish only trusted code. Live operations such as approvals require a connected relay. Queued messages survive reconnects.

## Publish

```sh
gleam publish "$HOME/Library/Application Support/Gleam/reviews/layout.html"
gleam publish ./dist --id journal --title Journal --pinned
gleam list
```

Reports and mockups stay in chat until you choose **Add to Apps** in the expanded preview. That action publishes a web app snapshot to your configured host. Publishing the same review file from its originating chat with the CLI keeps its identity and decisions. Use the same file to publish updates. Use `--cover image.png` for a preview and `--artwork icon.png` for square app artwork.

## Give a mini app a live API

Start with a Void app that builds an offline entry at `index.html` and calls relative paths such as `/api/forecast`. Create both projects on the same platform before binding them. For a host project called `gleam`, add the following to the mini app’s Void config.

```ts
import { defineConfig } from 'void/config';

export default defineConfig({ callers: { gleam: 'gleam' } });
```

Allow Gleam on each intended route, for example in `routes/api/forecast.ts`.

```ts
import { defineHandler } from 'void';

export const allowApps = ['gleam'];
export const GET = defineHandler((c) => c.json({ snow: 12 }));
```

The allowlist controls [app calls](https://void.cloud/guide/calling-another-app). Protect the mini app’s public hostname separately. Bind a local alias to the mini app’s project slug and publish its offline assets.

```sh
gleam setup --app snow=snow-forecast
gleam publish ~/Projects/apps/snow --id snow --title Snow --upstream snow --deploy
```

The explicit `--deploy` flag deploys the mini app to its bound project before packing the build. Omit it to use an existing build. The iPhone requests the API through the installed revision. Gleam checks that the app is available, then makes a GET-only `callApp` request. It never forwards phone credentials or follows redirects. Cache the last successful response in the app for offline use.

## Run everything on one Mac

Run `gleam setup --host --local --origin https://your-private-host.example` on the Mac with your authenticated Codex CLI and project checkouts. Forward the private HTTPS gateway to `127.0.0.1:5746`. The login agent runs the catalog and relay together and can start the Codex daemon without the desktop window. Keep the account signed in and the Mac awake. A local Myflare gateway on port 5747 is optional for mini app APIs.

## Keep Codex on a separate Mac

For an existing SSH installation, keep the catalog on the server and run these commands on the Mac that owns the Codex threads. Use an SSH alias that works without an interactive prompt. The server needs Node.js and the matching Gleam source at `~/Projects/gleam/mobile`.

```sh
export GLEAM_REMOTE=your-ssh-alias
gleam list
gleam relay install
gleam relay status
```

For a custom SSH gateway, supply its public HTTPS origin with `gleam pair --origin https://your-private-host.example`. Without an override the SSH pairing flow uses the server’s Tailscale DNS name on port 8443. Keep the alias in the publishing shell or CLI wrapper for future commands. The login agent remembers it across updates. Stop any independently managed relay before installing this one. Preserve the existing phone key and routing database on the Codex Mac. SSH mode keeps phone signing and pairing separate.

## Self-host on Linux

Existing Myflare installations can stay on their existing host and SSH relay. Without a Void configuration the CLI uses the local SQLite registry by default. Use `--local` to force it or `--remote <ssh-host>` for another checkout at `~/Projects/gleam/mobile`. The loopback service runs with `GLEAM_TOKEN_FILE=/path/to/token node server.mjs`. Expose it only through your private HTTPS gateway. For local web APIs use `--upstream app.localhost` and set `GLEAM_MYFLARE_PORT` on the server if the gateway uses a port other than 5747.

## Edit an open app from chat

Keep the app chat visible while the agent reads and changes local data. The Mac relay matches the paired device’s app and conversation with the requesting Codex thread. The command waits for the phone to confirm each edit. It never queues a write for later.

```sh
gleam data packing
gleam data packing --version "$version" < change.json
```

The first command returns a version and data. For native apps with saved row collections, send the complete updated data object, preserving unrelated rows and unique IDs. For a fate client, send one edit such as `{"type":"Item","id":"gloves","values":{"packed":true}}`. Add `"create":true` for a new record. If the version changed or the command timed out, read again before attempting another change.

For a web app, import `withGleam` from this directory’s `fate.mjs` and use `withGleam(createClient(options)).registerClientSchema(schema, define)`. The wrapper discovers stored fields on local types and installs client mutations. No per-feature agent endpoints are needed. Only enable this on clients whose local data may be shared with the agent. Keep secrets and sensitive data in a separate store. Field name filtering cannot identify sensitive values inside app payloads.

When Gleam desktop is running, matching Codex projects can also share their display names, icons, tints and order with the phone.
