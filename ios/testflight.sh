#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
team=${DEVELOPMENT_TEAM:?Set DEVELOPMENT_TEAM to the App Store Connect team ID}
bundle=${GLEAM_BUNDLE_ID:-tech.nakazawa.gleam}
build=${1:?Pass the next TestFlight build number}
[[ $build =~ ^[1-9][0-9]*$ ]] || { echo 'Expected a positive build number.' >&2; exit 1; }

work=$(mktemp -d "${TMPDIR:-/tmp}/gleam-testflight.XXXXXXXX")
echo "Archiving $bundle build $build in $work"
export_plist="$work/ExportOptions.plist"
plutil -create xml1 "$export_plist"
plutil -insert method -string app-store-connect "$export_plist"
plutil -insert destination -string upload "$export_plist"
plutil -insert teamID -string "$team" "$export_plist"
plutil -insert signingStyle -string automatic "$export_plist"
plutil -insert testFlightInternalTestingOnly -bool YES "$export_plist"
plutil -insert manageAppVersionAndBuildNumber -bool NO "$export_plist"

xcodebuild -project Gleam.xcodeproj -scheme Gleam -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$work/Gleam.xcarchive" \
  DEVELOPMENT_TEAM="$team" GLEAM_BUNDLE_ID="$bundle" CURRENT_PROJECT_VERSION="$build" \
  -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath "$work/Gleam.xcarchive" \
  -exportOptionsPlist "$export_plist" -exportPath "$work/upload" -allowProvisioningUpdates
