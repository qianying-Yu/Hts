#!/usr/bin/env bash
# Build the macOS-only native helper (universal binary when possible).
set -euo pipefail

cd "$(dirname "$0")/.."
SRC="resources/ocr/main.swift"
OUT="resources/ocr/hts-helper"
DEPLOY="12.0"
FRAMEWORKS=(-framework AppKit -framework Vision -framework ApplicationServices -framework CoreGraphics)

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "[hts] non-macOS host: skipping native helper (Windows uses tesseract.js)"
  exit 0
fi

if ! command -v swiftc >/dev/null 2>&1; then
  echo "[hts] swiftc not found: skipping native helper"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

build_arch() {
  swiftc -O -target "$1-apple-macos${DEPLOY}" "${FRAMEWORKS[@]}" \
    -o "$TMP/hts-helper-$1" "$SRC"
}

if build_arch arm64 && build_arch x86_64 && \
   lipo -create -output "$OUT" "$TMP/hts-helper-arm64" "$TMP/hts-helper-x86_64"; then
  echo "[hts] built universal helper"
else
  echo "[hts] universal build failed, falling back to host architecture"
  swiftc -O "${FRAMEWORKS[@]}" -o "$OUT" "$SRC"
fi

chmod +x "$OUT"
echo "[hts] -> $OUT"
lipo -info "$OUT" 2>/dev/null || file "$OUT"
"$OUT" trusted || true
