#!/usr/bin/env bash
# Personal Mac builds only. Keep the public release and updater paths separate.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != Darwin ]]; then
  echo "Local macOS signing requires a Mac." >&2
  exit 1
fi

# A self-signed identity need not be a trusted root, so omit -v. Match the
# exact name and sign by fingerprint to avoid codesign's substring matching.
name="Opus Local Development"
fingerprint="$(/usr/bin/security find-identity -p codesigning |
  awk -F'"' -v name="$name" '$2 == name { split($1, fields, " "); print fields[2] }' |
  sort -u)"
if [[ ! "$fingerprint" =~ ^[[:xdigit:]]{40}$ ]]; then
  echo "Expected one code signing identity named '$name'. See docs/releasing.md." >&2
  exit 1
fi

unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID
unset APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PASSWORD
export APPLE_SIGNING_IDENTITY="$fingerprint"
export CARGO_TARGET_DIR="$PWD/src-tauri/target/local-macos"

# With SDK 27.3, dyld can reject Rust proc macros with a misaligned LINKEDIT
# string pool. Use the working side-by-side SDK only for this local build.
if [[ -z "${SDKROOT:-}" && "$(xcrun --sdk macosx --show-sdk-version)" == 27.3 ]] &&
   sdk="$(xcrun --sdk macosx26.5 --show-sdk-path 2>/dev/null)"; then
  export SDKROOT="$sdk"
  echo "Using macOS SDK 26.5 for local signing builds."
fi

# Only this build opts in to local re-signing during updates. The signature
# seals the public certificate fingerprint into the bundle's Info.plist.
mkdir -p "$CARGO_TARGET_DIR"
cat > "$CARGO_TARGET_DIR/OpusLocalSigning.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>OpusLocalSigningIdentity</key><string>$fingerprint</string>
</dict></plist>
EOF
npm run tauri -- build --bundles app --config \
  '{"bundle":{"createUpdaterArtifacts":false,"macOS":{"infoPlist":"target/local-macos/OpusLocalSigning.plist"}}}'

app="$CARGO_TARGET_DIR/release/bundle/macos/Opus.app"
if [[ "$(/usr/bin/plutil -extract OpusLocalSigningIdentity raw "$app/Contents/Info.plist")" != "$fingerprint" ]]; then
  echo "Personal update signing was not enabled in the bundle." >&2
  exit 1
fi
/usr/bin/codesign --verify --strict --deep --verbose=2 \
  -R="identifier \"com.xiongweini.markdown-edit\" and certificate leaf = H\"$fingerprint\"" "$app"
echo "Local build signed with $name at $app"
