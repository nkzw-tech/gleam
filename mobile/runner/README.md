# Run a Gleam project on Cloudflare

This experimental host runs one trusted project per deployment. Run Codex, Claude Code or both while your Mac is closed. The runner has its own checkout, credentials and conversation history. It never syncs your Mac’s files or login.

### Choose your agents

- **Codex** uses device sign-in on the runner. Existing deployments need no new secrets.
- **Claude Code** uses your Anthropic API key. Set the Worker secret `GLEAM_ANTHROPIC_API_KEY` before starting the runner. Anthropic bills these requests to the key’s account. Your Mac’s Claude subscription login stays on your Mac.
- **Both** share a checkout. Choose the agents to show and the default for new desktop chats in the cloud window under **Settings → Agents**. Right-click a project’s new chat icon to use the other agent once.

New iPhone chats use Codex by default. Set `GLEAM_PHONE_AGENT` to `claude` on the Worker to start them with Claude Code. Existing chats and retries keep their original agent. For a Claude-only setup, set both variables, choose Claude Code in the cloud window and skip Codex device sign-in. The Codex daemon still maintains the project registry without a login.

The runner reads these values at process start. After changing them, save your work and restart the container before opening a fresh cloud window. Treat this as one trust boundary. Agents and commands run as the same Linux user and can access that user’s files and credentials. Only run trusted projects and pair trusted devices.

### Check it locally

Install dependencies from the repository root. From this directory run:

```sh
node smoke.mjs
# With Claude Code installed, also exercise both agents
GLEAM_TEST_CLAUDE=1 node smoke.mjs
vp build
../node_modules/.bin/tsrs --noEmit
```

The smoke test uses the installed Codex CLI, temporary storage, loopback ports 5746, 5750 and 5751 and a local model fixture. It checks a mid-turn disconnect and the phone catalog. To run the same check inside the Linux image with external networking disabled, use the following commands from this directory.

```sh
node prepare.mjs
docker build --platform linux/amd64 -t gleam-runner:local-test image
docker run --rm --platform linux/amd64 --network none --user node \
  -e GLEAM_TEST_IMAGE=1 -e GLEAM_TEST_CLAUDE=1 -w /opt/gleam \
  -v "$PWD/smoke.mjs:/opt/gleam/smoke.mjs:ro" \
  -v "$PWD/../../scripts/claude-fixture.mjs:/opt/gleam/claude-fixture.mjs:ro" \
  gleam-runner:local-test node smoke.mjs
```

Neither check needs credentials. For the gateway, provide disposable runner and phone secrets as described below and run `vp dev --host 127.0.0.1` with Docker running. Test an authenticated phone request followed by at least two WebSocket connections to `/codex`. A plain HTTP readiness probe on the WebSocket port can break subsequent upgrades in workerd, so the runner reserves port 5751 for readiness.

### Configure a private host

Use a separate Void project for each runner. Keep all three container ports private. Anyone with the desktop bearer token can control the configured agents, including executing commands. The phone token and key together also give control. Give them only to your own devices.

Set these secrets on the runner Worker. Keep local copies outside the repository.

- Generate independent random values for `GLEAM_RUNNER_TOKEN` and `GLEAM_PHONE_TOKEN` with `openssl rand -hex 32` each.
- Generate `GLEAM_PHONE_KEY` with `openssl rand -base64 32`.
- Optionally set `GLEAM_REPOSITORY` to a trusted GitHub `owner/repo` and `GLEAM_CLONE_TOKEN` to a read-only token scoped to that repository. Git receives it on the initial clone. The remote URL contains no credentials. Changing the secret does not replace an existing checkout.

Run `../node_modules/.bin/void connect --platform cloudflare` in this directory before setting secrets. Pick a unique Worker name under `cloudflare.name` in `void.config.ts`. With Docker running and the intended account selected, deploy from this directory:

```sh
node prepare.mjs
../node_modules/.bin/void deploy --platform cloudflare
```

Keep the runner on its own HTTPS origin. Create a private JSON file outside the checkout with mode 600 containing `{"origin":"https://your-runner.example","token":"your-runner-token"}`. Use the desktop bearer token.

When Linux blocks nested sandboxing with `bwrap: pivot_root: Operation not permitted`, a trusted single-user runner can set `"containerSandbox": true` in the desktop profile. This uses Codex's external sandbox policy for desktop turns. Commands can access the network and all files readable by the container user, including the runner's Codex credentials. Keep host mounts and other users' data out of the container. The setting defaults to off and does not apply to phone-initiated turns.

From this directory:

```sh
export GLEAM_RUNNER_PROFILE="$HOME/.config/gleam/runner.json"
# Only for Codex
node login.mjs
```

For Codex, complete the device code flow in your browser. In your local Gleam window, open **Settings → Connections → Connect existing agent**. Select the private JSON profile, verify the hostname and click **Open cloud window**. Gleam remembers the profile path and hostname. Forgetting the profile leaves the deployment and any open windows running. You can also launch from that shell with `/Applications/Gleam.app/Contents/MacOS/Gleam`. A normal launch without the variable still uses your Mac. Each HTTPS origin gets a separate desktop profile. Use the project marked “Cloud”. Local file pickers, local services and Codiff's local checkout tools are unavailable for this project.

For a dedicated iPhone test build, provision the existing launch variables `GLEAM_SERVER` (HTTPS origin), `GLEAM_TOKEN` (phone token) and `GLEAM_PHONE_KEY` (base64 key). This replaces the active host in Keychain. Never put the desktop token on the phone. The container includes the Gleam CLI and Apollo skills for publishing standalone reviews and mini apps to its own catalog.

### Operational limits

Deploying a new image can leave an existing workspace running the previous version. Test upgrades on a fresh workspace first. Save unpushed work and back up the conversation history you need before replacing a workspace. An idle snapshot can restore files from the old image.

An open desktop connection keeps the container running. After the last interaction it can run for another 5 hours and 55 minutes, including billable idle time. A longer detached turn can be interrupted. Void's experimental idle snapshots include the checkout, local catalog, agent configuration, credentials and conversation history. Restrict Cloudflare account access accordingly. A crash, forced stop or snapshot expiry can lose changes. Push work you need to keep. Snapshots restore files without restoring running processes. After a disconnect check the thread before resending a message.
