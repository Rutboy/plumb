#!/usr/bin/env bash
set -euo pipefail

app="${1:?Pass the path to Plumb.app}"
bin="$app/Contents/MacOS/plumb"
echo "Verifying $app"
architectures="$(lipo -archs "$bin")"
test -s "$app/Contents/_CodeSignature/CodeResources"
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
info="$app/Contents/Info.plist"
test -n "$(/usr/libexec/PlistBuddy -c 'Print NSMicrophoneUsageDescription' "$info")"
test "$(/usr/libexec/PlistBuddy -c 'Print LSMinimumSystemVersion' "$info")" = 13.0
for arch in arm64 x86_64; do
  if [[ " $architectures " != *" $arch "* ]]; then
    echo "Missing macOS architecture $arch in $app" >&2
    exit 1
  fi
  signature="$(codesign --display --architecture "$arch" --verbose=4 "$app" 2>&1)"
  grep -Fx 'Signature=adhoc' <<< "$signature"
  if ! codesign --display --architecture "$arch" --entitlements - --xml "$app" |
    python3 -c 'import plistlib, sys
try:
    entitlements = plistlib.loads(sys.stdin.buffer.read())
except plistlib.InvalidFileException:
    sys.exit(1)
key = "com.apple.security.device.audio-input"
sys.exit(set(entitlements) != {key} or entitlements[key] is not True)'; then
    echo "Expected only the microphone entitlement for $arch in $app" >&2
    exit 1
  fi
  echo "Verified $arch ad-hoc signature and audio-input entitlement"
done
for helper in plumb-ffmpeg plumb-ffprobe; do
  lipo "$app/Contents/MacOS/$helper" -verify_arch arm64 x86_64
done
node scripts/verify-media.mjs "$app/Contents/MacOS"
node scripts/verify-release-binary.mjs "$bin"
node scripts/verify-bundle-notices.mjs "$app/Contents/Resources/licenses"
