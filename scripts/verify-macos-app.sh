#!/usr/bin/env bash
set -euo pipefail

app="${1:?Pass the path to Plumb.app}"
bin="$app/Contents/MacOS/plumb"
echo "Verifying $app"
architectures="$(lipo -archs "$bin")"
test -s "$app/Contents/_CodeSignature/CodeResources"
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
signature="$(codesign --display --verbose=4 "$app" 2>&1)"
grep -Fx 'Signature=adhoc' <<< "$signature"
for arch in arm64 x86_64; do
  if [[ " $architectures " != *" $arch "* ]]; then
    echo "Missing macOS architecture $arch in $app" >&2
    exit 1
  fi
  if ! codesign --display --architecture "$arch" --entitlements - --xml "$app" |
    python3 -c 'import plistlib, sys
try:
    entitlements = plistlib.loads(sys.stdin.buffer.read())
except plistlib.InvalidFileException:
    sys.exit(1)
sys.exit(entitlements.get("com.apple.security.device.audio-input") is not True)'; then
    echo "Missing macOS microphone entitlement for $arch in $app" >&2
    exit 1
  fi
done
node scripts/verify-release-binary.mjs "$bin"
node scripts/verify-bundle-notices.mjs "$app/Contents/Resources/licenses"
