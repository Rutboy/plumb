#!/usr/bin/env bash
set -euo pipefail

app="${1:?Pass the path to Plumb.app}"
bin="$app/Contents/MacOS/plumb"
echo "Verifying $app"
lipo "$bin" -verify_arch arm64 x86_64
test -s "$app/Contents/_CodeSignature/CodeResources"
codesign --verify --deep --strict --all-architectures --verbose=2 "$app"
signature="$(codesign --display --verbose=4 "$app" 2>&1)"
grep -Fx 'Signature=adhoc' <<< "$signature"
node scripts/verify-release-binary.mjs "$bin"
node scripts/verify-bundle-notices.mjs "$app/Contents/Resources/licenses"
