#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
archive="$PWD/out/$(node scripts/pack-cli.mjs)"
tmp=$(mktemp -d)
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1],{recursive:true})" "$tmp"' EXIT
cd "$tmp"
unset GLEAM_REMOTE GLEAM_HOST GLEAM_SERVER CODEX_THREAD_ID
export GLEAM_CLI_HOME="$tmp/cli" GLEAM_VOID_HOME="$tmp/config" CODEX_HOME="$tmp/codex" GLEAM_HOME="$tmp/db"
npm install --prefix "$tmp" --no-fund --no-audit "$archive"
original_path=$PATH
export PATH="$tmp/node_modules/.bin:$PATH"
gleam --version
GLEAM_DATA="$tmp/workspace" gleam workspace pair | grep -E '^Enter [0-9]{6} ' >/dev/null
test -f "$tmp/workspace/workspaces/invite"
# A temporary npm install can disappear before SSH starts the worker.
worker="$GLEAM_CLI_HOME/workers/current/mobile"
test -f "$worker/claude.mjs"
test -f "$worker/claude-plugin/.claude-plugin/plugin.json"
test -f "$worker/../skills/mockup/SKILL.md"
GLEAM_DATA="$tmp/workspace" node "$worker/workspaceHost.mjs" workspace serve </dev/null
GLEAM_DATA="$tmp/workspace" gleam workspace pair | grep -E '^Enter [0-9]{6} ' >/dev/null
test ! -e "$GLEAM_CLI_HOME/node_modules"
# Exercise the packaged desktop path without installing anything on the runner.
if [[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]; then
  (
    mkdir "$tmp/tools"
    cat > "$tmp/tools/brew" <<'SH'
#!/bin/sh
echo "$*" >> "$GLEAM_CLI_HOME/brew.log"
SH
    chmod +x "$tmp/tools/brew"
    export HOME="$tmp" GLEAM_CLI_HOME="$tmp/basic" CODEX_HOME="$tmp/basic-codex" PATH="$tmp/tools:$PATH"
    mkdir -p "$GLEAM_CLI_HOME" "$CODEX_HOME/skills/design"
    echo custom > "$CODEX_HOME/skills/design/SKILL.md"
    gleam setup --mac --skills --yes
    gleam update
    test -f "$CODEX_HOME/skills/gleam/SKILL.md"
    grep -qx custom "$CODEX_HOME/skills/design/SKILL.md"
    test ! -e "$GLEAM_CLI_HOME/platform.local.json"
    test ! -e "$GLEAM_CLI_HOME/device.json"
    test -z "$(find "$GLEAM_CLI_HOME" -name node_modules -print -quit)"
    diff - "$GLEAM_CLI_HOME/brew.log" <<'LOG'
tap nkzw-tech/tap https://github.com/nkzw-tech/homebrew-tap
install --cask nkzw-tech/tap/gleam
upgrade --cask nkzw-tech/tap/gleam
LOG
  )
fi
# Materialize the CLI with its pinned dependencies before changing HOME.
gleam --help >/dev/null
# Use a separate profile with only a managed SSH relay and Mac app.
# It must still reach the installed updater without shell or platform settings.
if [[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]; then
  (
    export HOME="$tmp" PATH="$tmp/tools:$PATH"
    cat > "$tmp/tools/launchctl" <<'SH'
#!/bin/sh
echo "$1" >> "$HOME/relay.log"
SH
    chmod +x "$tmp/tools/launchctl"
    gleam relay install --remote example-host
    touch "$GLEAM_CLI_HOME/mac.managed"
    gleam update
    test "$(grep -c '^bootstrap$' "$tmp/relay.log")" = 2
    grep -q 'example-host' "$HOME/Library/LaunchAgents/tech.nakazawa.gleam.relay.plist"
    rm "$GLEAM_CLI_HOME/mac.managed"
  )
fi
gleam setup --local --origin https://gleam.example.org --yes
gleam skills
test -f "$CODEX_HOME/skills/gleam/SKILL.md"
test -f "$CODEX_HOME/skills/visualize/SKILL.md"
echo '<h1>Report</h1>' > report.html
gleam publish report.html --id fixture --kind web
gleam list | grep '"id": "fixture"'
cd "$tmp"/cli/*/mobile
# Load the installed relay and its Fate runtime outside the checkout.
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import './websocket.mjs';
import { RepositoryTracker } from '../agent/repositories.ts';
const tracker = new RepositoryTracker(process.cwd());
await assert.rejects(tracker.changes('unknown'), /unavailable/);
import { describeVisual } from '../agent/visual.ts';
const visual = describeVisual('<meta name="gleam-presentation" content="inline"><title>Latency</title>');
assert.equal(visual.presentation, 'inline');
assert.equal(visual.searchText, 'Latency');
import { dynamicCall } from '../agent/tools.ts';
const tool = await dynamicCall({device:'iphone'}, {tool:'gleam_environment',arguments:{}});
assert(tool.success);
assert.equal(JSON.parse(tool.contentItems[0].text).device,'iphone');
import { createDirectory, createRelayGraph } from '../agent/workspace.ts';
const directory = createDirectory();
const chat = { active: true, id: 'fixture', title: 'Package test' };
directory.replace([], [chat], []);
assert.equal(directory.read().threads[0].id, chat.id);
const stream = createRelayGraph();
stream.delta({ id: 'reply', text: 'Hello', threadId: chat.id, turnId: 'turn', type: 'delta' });
assert.equal(stream.get(chat.id).text, 'Hello');
JS
node_modules/.bin/vp build
if [[ "${1:-}" == --ios ]]; then
  cd ../ios
  # Keep the temporary CLI bin path out of Xcode's linker inputs.
  export PATH="$original_path"
  derived="$tmp/build"
  if [[ -n "${GLEAM_IOS_CACHE:-}" ]]; then
    # Xcode keys its build graph by absolute path and input timestamps. Fresh
    # CLI installs randomize both, so mirror only changed files at a stable path.
    [[ "$GLEAM_IOS_CACHE" = /* ]] || { echo 'GLEAM_IOS_CACHE must be absolute' >&2; exit 1; }
    cache="$GLEAM_IOS_CACHE/packed-iphone"
    mkdir -p "$cache/source"
    rsync -rc --delete ./ "$cache/source/"
    cd "$cache/source"
    derived="$cache/build"
  fi
  xcodebuild -quiet -project Gleam.xcodeproj -scheme Gleam -configuration Release \
    -destination generic/platform=iOS -derivedDataPath "$derived" \
    -disableAutomaticPackageResolution -skipPackageUpdates \
    COMPILER_INDEX_STORE_ENABLE=NO DEBUG_INFORMATION_FORMAT=dwarf \
    GLEAM_BUNDLE_ID=dev.gleam.personal.fixture CODE_SIGNING_ALLOWED=NO build
  app="$derived/Build/Products/Release-iphoneos/Gleam.app"
  test -x "$app/Gleam"
  extension="$app/PlugIns/GleamWidgets.appex"
  test -x "$extension/GleamWidgets"
  test "$(plutil -extract CFBundleIdentifier raw "$extension/Info.plist")" = dev.gleam.personal.fixture.widgets
fi
