# Gleam

Gleam brings Codex and Claude Code conversations, interactive reports and personal apps to Mac and iPhone. Use the desktop client on its own or pair an iPhone directly with your Mac.

## Install Gleam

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

Press Space to select the Mac app, iPhone app, hosting and relay, or Codex skills. Press Enter to continue.

The Mac app option runs the same Homebrew install. Only the [iPhone build](ios/README.md) needs Xcode. See the [setup guide](mobile/README.md) for remote Void hosting, Linux self-hosting, pairing and updates.

## Run the desktop client

For a workspace that can run while your Mac is offline, see the experimental [Cloudflare runner](mobile/runner/README.md). Each runner has its own checkout and chat history. Use Codex device sign-in, an Anthropic API key for Claude Code, or both.

Gleam uses your installed Codex CLI for authentication, models, conversations and turns. Run `codex login` before starting Gleam. Gleam follows your installed Codex configuration. If you explicitly set `sandbox_mode = "danger-full-access"` and `approval_policy = "never"`, Gleam requests those settings for new, resumed and branched chats and their turns. Setting `GLEAM_FULL_ACCESS=1` before launch explicitly requests unrestricted filesystem access and disables approvals. Use that option only with trusted projects.

To use another Codex binary, set `GLEAM_CODEX_BIN` before starting the app. `GLEAM_DATA` overrides the local profile directory. Codex still uses its own home.

### Use Claude Code

Set up the `claude` command on your Mac, verify it works in Terminal and restart Gleam. In **Settings → Agents**, **Automatic** enables all detected agents. Choose **Codex** or **Claude Code** to show only that agent’s chats on this Mac.

With both agents enabled, Gleam asks which one to use when you start a new chat. You can set a **New chat default** and choose each agent’s model and reasoning effort separately. To override your default once, right-click the new chat icon beside a project. Existing chats keep their original agent.

On your Mac, Gleam uses your installed Claude Code CLI and its existing authentication. It doesn't ask for an API key. Model access and usage depend on your Claude Code configuration. Claude queues follow-ups until the current turn ends. It asks for tool approvals by default, independently of Codex.

For a trusted local setup, set `"permissionMode": "bypassPermissions"` in `Claude/settings.json` inside the Gleam profile and restart the Claude host. On macOS the profile is `~/Library/Application Support/Gleam` by default. This allows commands and file changes without individual approval across local Gleam chats, including requests from your paired phone. Claude Code still enforces [its permission restrictions](https://code.claude.com/docs/en/permissions). Remove the setting to restore manual approvals.

Only Claude chats started in Gleam appear by default. **Show Claude Code chats started outside Gleam** adds other local sessions to the sidebar, search and paired phone directory. Renaming, archiving or deleting an imported chat changes the original Claude Code session.

On a paired iPhone, tap the model in the composer to choose a model and reasoning effort for your next message. New chats offer Codex and Claude Code when both are available. Open Gleam on your Mac first so the relay can connect to Claude Code. Existing chats keep their agent. A cloud runner uses its configured agent for new chats.

## Add another workspace

Gleam runs locally until you add another computer. Each workspace uses its own Codex and Claude Code sign-ins, projects and checkouts. Chats stay with the machine and agent where they started.

1. Use Node.js 26.12 or newer on the other computer. Check that you can reach it from your Mac with noninteractive SSH, for example over your tailnet. Verify its SSH host key before pairing.
2. On the other computer, run `npx @nkzw/gleam workspace pair`. This saves the worker for future connections without a global install. For guided setup, run `npx @nkzw/gleam workspace add` instead to set a name, a fallback folder and which agents to offer. The code expires after five minutes.
3. In Gleam on your Mac, open **Settings → Add workspace**. Enter your SSH destination and the code. Pick which agents to use and link checkouts that should appear together in the sidebar.

Use the project’s new chat menu to choose a machine and agent. A project default can skip that choice. The device icon identifies the destination. If the machine goes offline, your draft stays on this device. Pause a workspace to stop connecting without losing its pairing.

Drop files into a remote chat to upload them to that machine. The desktop notes panel edits Markdown in the remote workspace or its `~/Notes` folder. Reports and mockups open inline and save choices on the machine that created them.

To use a second Mac while the first one sleeps, [pair its relay directly with your iPhone](mobile/README.md#connect-another-mac-directly). Only the selected machine and its host need to be reachable.

Alternatively, turn on read-only access or control in desktop workspace settings to forward chats through an existing paired Mac. Forwarding is off by default and requires that Mac’s relay and SSH connection to stay online. Control lets paired devices with write access run commands on the remote machine. If you also pair that machine directly, Gleam shows it once and prefers the direct connection.

## Work in a thread

Use ⌘N for a new chat, ⌘P to search, ⌘⌥R to rename and ⌘, for settings. Right-click a project or chat for more actions. Drag a chat to another project to organize it. The thread retains its original checkout. For older conversations without a server project, Gleam reads Codex Desktop’s local sidebar assignments in read-only mode. If Desktop has no assignment, only an exact folder match with one project counts. Explicitly unassigned and ambiguous conversations stay in Chats. Gleam reads existing Codex projects and keeps custom groups, icons and default folders in the local profile.

Search matches loaded titles and projects immediately. Enter at least two characters to search messages as well. Select a highlighted excerpt to jump to the message. Search archived chats separately under Settings → Projects.

Gleam caches user messages and final replies in a local SQLite search index, including archived conversations. The cache is plain text inside the private Gleam profile. To rebuild it, quit Gleam and remove only the `Search` directory in that profile. Each provider retains its original conversations.

When Codex Desktop’s local server is running at launch, Gleam connects to it and follows thread activity across both apps. Opening a thread reads its history without resuming it. If the server is unavailable or you set `GLEAM_CODEX_BIN`, Gleam starts a private server. Private servers share saved history but only report their own live activity.

Enter queues a message while a turn runs. ⌘Enter steers it immediately. Change the default in Settings. Gleam uses the shared Codex queue for compatible follow-ups. Use Codex 0.180.0 or newer and run `codex app-server daemon start` before opening Gleam if you want queued work to continue after you quit. A stopped writer can resume from the chat.

Claude follow-ups and messages that need extra context or different settings stay on the Mac. After restarting Gleam, choose **Resume queue** to continue those messages.

Open Markdown files with the notes toggle. Right-click a tab to pin it. Drag tabs within either group or use Option+Shift+Left or Right. Closing a tab preserves its pin for reopening. Only paths for open pinned tabs are included automatically, even when the panel is hidden. Use the editor to attach a file or selection explicitly. The instruction to keep notes read-only is a convention for the agent. Full access still permits writes.

Click a changed file to open the embedded Codiff tree. Review a commit, a range or working changes. Thread badges come from local branch changes observed during a turn. Concurrent turns and branch switches can prevent attribution. A manual commit made during one turn can receive its badge.

Codex allows one writer per conversation. If another app holds the chat open, the draft stays in the composer. Retry after that session closes or use **Branch and send** to continue with the same history in a separate conversation. **Restore message** brings an interrupted prompt back into the editor without submitting it.

## Interactive replies

Each build copies Apollo’s design, mockup and report skills into the bundle. Gleam passes rendering guidance and the bundled skill paths with its own prompts on a shared server. On a private server it registers the skill directory directly. The agent can link standalone HTML under the profile’s `reviews` directory or the Codex home’s `visualizations` directory.

Each file runs on its own loopback origin in a sandboxed frame without the desktop bridge. Expanding the frame retains the current interaction. External browser previews use the same local server while Gleam is running. Apollo writes mockup decisions beside the HTML. Apply choices sends the continuation to the active agent. Saving a choice by itself does not start a turn.

With a paired relay, expand a report or mockup and choose **Add to Apps** to save that version on your configured host. Open it from Apps on iPhone to use it offline or return to the original chat. Mockup choices stay in sync with the same review.

See [how Gleam fits together](ARCHITECTURE.md) for the path from a local review to a queued reply and back to Codex.

## Development

From a checkout with Node.js 26.12 or newer and Vite+ installed, run

```sh
vp install --frozen-lockfile
vp run start
```

On macOS, `pnpm run package` creates an ad hoc signed `out/Gleam.app`.

## Verification

Run `vp install --frozen-lockfile` once at the repository root. The desktop client and mobile host share the same pnpm workspace. Use `vp check` at the root for formatting, lint and type checks, including the JavaScript CLI. The pre-commit hook runs `vp check --fix` on staged files. Run `vp test run` for the Vitest suite with fastforks.

Run `vp run verify:mobile` for the Void build, local integration tests and Swift persistence tests. Run `vp run verify` to include the desktop build, unit tests and Electron tests. See [Release checks](RELEASING.md) to check the standalone npm archive and compile the iPhone app. The UI tests use temporary profiles and repositories. The Codex integration test uses the installed CLI with an isolated home and a local streaming provider. It sends no paid model requests.

With Claude Code installed, run `vp run build` followed by `node scripts/claude-smoke.mjs`. This uses a hidden desktop window, a temporary Claude profile and a local model fixture. It covers a pending question across a relaunch, tool use, a subagent, an inline review and a follow-up after the host exits.

Run `node scripts/workspace-smoke.mjs --claude` to exercise both agent adapters across two isolated workspaces with the installed Claude CLI and a local model fixture. The standard smoke suite uses a local SSH stand-in and the Codex fixture. Neither test connects to paired computers.
