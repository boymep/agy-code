#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SRC_DIR="${ROOT_DIR}/scripts/macos-notifier"
OUT_APP="${ROOT_DIR}/vendor/mac.noindex/AgyCodeNotifier.app"
TMP_DIR="$(mktemp -d /tmp/agy-notifier.XXXXXX)"
trap 'rm -rf "${TMP_DIR}"' EXIT

rm -rf "${OUT_APP}"
mkdir -p "${OUT_APP}/Contents/MacOS" "${OUT_APP}/Contents/Resources"
cp "${SRC_DIR}/Info.plist" "${OUT_APP}/Contents/Info.plist"

# Build AppIcon.icns from media/icon.png
SRC_ICON="${ROOT_DIR}/media/icon.png"
sips -s format icns -z 256 256 "${SRC_ICON}" --out "${OUT_APP}/Contents/Resources/AppIcon.icns" >/dev/null

# Compile Universal (arm64 + x86_64) Objective-C binary
COMMON_FLAGS=(
  -fobjc-arc
  -Os
  -Wall
  -Wextra
  -Werror
  -mmacosx-version-min=11.0
  -framework Foundation
  -framework AppKit
  -framework UserNotifications
)

clang -arch arm64 "${COMMON_FLAGS[@]}" "${SRC_DIR}/main.m" -o "${TMP_DIR}/AgyCodeNotifier-arm64"
clang -arch x86_64 "${COMMON_FLAGS[@]}" "${SRC_DIR}/main.m" -o "${TMP_DIR}/AgyCodeNotifier-x86_64"
lipo -create -output "${OUT_APP}/Contents/MacOS/AgyCodeNotifier" \
  "${TMP_DIR}/AgyCodeNotifier-arm64" \
  "${TMP_DIR}/AgyCodeNotifier-x86_64"
chmod 755 "${OUT_APP}/Contents/MacOS/AgyCodeNotifier"

# Ad-hoc sign the app bundle (required on Apple Silicon)
codesign --force --deep --sign - --identifier "com.boymep.agy-code.notifier" "${OUT_APP}"

echo "Built ${OUT_APP}:"
file "${OUT_APP}/Contents/MacOS/AgyCodeNotifier"
du -sh "${OUT_APP}"
codesign --verify --deep --strict --verbose=2 "${OUT_APP}"
