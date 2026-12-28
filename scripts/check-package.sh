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
export PATH="$tmp/node_modules/.bin:$PATH"
gleam --version
# Exercise the packaged desktop path without installing anything on the runner.
if [[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]]; then
  (
    mkdir "$tmp/tools"
    cat > "$tmp/tools/brew" <<'SH'
#!/bin/sh
echo "$*" >> "$GLEAM_CLI_HOME/brew.log"
SH
    chmod +x "$tmp/tools/brew"
    export GLEAM_CLI_HOME="$tmp/basic" CODEX_HOME="$tmp/basic-codex" PATH="$tmp/tools:$PATH"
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
gleam setup --local --origin https://gleam.example.org --yes
gleam skills
test -f "$CODEX_HOME/skills/gleam/SKILL.md"
echo '<h1>Report</h1>' > report.html
gleam publish report.html --id fixture --kind report
gleam list | grep '"id": "fixture"'
cd "$tmp"/cli/*/mobile
node --input-type=module -e "await import('./websocket.mjs')"
node_modules/.bin/vp build
if [[ "${1:-}" == --ios ]]; then
  cd ../ios
  xcodebuild -quiet -project Gleam.xcodeproj -scheme Gleam -configuration Release \
    -destination generic/platform=iOS -derivedDataPath "$tmp/build" \
    GLEAM_BUNDLE_ID=dev.gleam.personal.fixture CODE_SIGNING_ALLOWED=NO build
  app="$tmp/build/Build/Products/Release-iphoneos/Gleam.app"
  test -x "$app/Gleam"
  extension="$app/PlugIns/GleamWidgets.appex"
  test -x "$extension/GleamWidgets"
  test "$(plutil -extract CFBundleIdentifier raw "$extension/Info.plist")" = dev.gleam.personal.fixture.widgets
fi
