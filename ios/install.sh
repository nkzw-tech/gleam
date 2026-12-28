#!/bin/bash
set -eu
cd "$(dirname "$0")"
device=${1:?Pass the paired iPhone identifier}
destination="${GLEAM_DERIVED_DATA:-$HOME/Library/Developer/Xcode/DerivedData/GleamPhone}"
team=${DEVELOPMENT_TEAM:?Set DEVELOPMENT_TEAM to your local Apple team ID}
xcodebuild -project Gleam.xcodeproj -scheme Gleam -configuration Release -derivedDataPath "$destination" \
 -destination "platform=iOS,id=$device" DEVELOPMENT_TEAM="$team" build
xcrun devicectl device install app --device "$device" "$destination/Build/Products/Release-iphoneos/Gleam.app"
if [[ -f ../mobile/platform.local.json ]]; then
  node ../mobile/cli.mjs pair "$device"
else
  ./pair.sh device "$device"
fi
