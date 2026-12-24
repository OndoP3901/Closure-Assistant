#!/bin/bash
# Build against this checkout only. No downloads or changes to the Windows build.
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:---run}
case "$mode" in
  --run|--build-only|--smoke-test) ;;
  *) echo "Usage: $0 [--run|--build-only|--smoke-test]" >&2; exit 2 ;;
esac
[[ $(uname -s) == Darwin && $(uname -m) == arm64 ]] || {
  echo '请在 Apple Silicon Mac 的原生终端运行。' >&2
  exit 1
}
xcrun --find clang >/dev/null
src=../shared/companion/upstream
assets="$src/assets"
mkdir -p build
work=$(mktemp -d "$PWD/build/stage.XXXXXX")
trap 'rm -rf "$work"' EXIT
name="Closure Pet"
source=mac-host.m
if [[ $mode == --smoke-test ]]; then
  name="Closure Pet Smoke"
  source=tests/smoke.m
fi
app="$work/$name.app"
res="$app/Contents/Resources"
dist="$res/dist"
mkdir -p "$app/Contents/MacOS" "$dist/src/core" "$dist/src/shared" "$dist/sounds"
cp Info.plist "$app/Contents/"
if [[ $mode == --smoke-test ]]; then
  plutil -replace CFBundleIdentifier -string org.closureassistant.pet.smoke "$app/Contents/Info.plist"
fi
xcrun clang -arch arm64 -mmacosx-version-min=13.0 -O2 -fobjc-arc \
  -framework Cocoa -framework WebKit -framework ServiceManagement \
  "$source" -o "$app/Contents/MacOS/closure-macos-pet"
cp usage.py "$res/"
cp web/{index.html,settings.js,pet.js,pet.css} "$assets/vendor/spine-canvas.js" "$dist/"
cp -R "$assets/spine" "$dist/"
cp "$assets/src/core/"{dialogue,env,voice-rotation}.js "$dist/src/core/"
cp "$assets/src/shared/protocol.js" "$dist/src/shared/"
cp ../themes/codex/palette/closure-dark.txt "$dist/"
cp "$assets/fonts/"{fusion-pixel-12px-zh_hans.woff2,OFL.txt} "$dist/"
cp -R "$assets/fonts/LICENSES" "$dist/"
cp "$src/"{NOTICE.md,LICENSE} "$assets/vendor/Spine-Runtimes-LICENSE.txt" ../THIRD-PARTY-NOTICES.md "$res/"
cp ../themes/codex/palette/LICENSE "$res/Codex-theme-LICENSE"

# WKWebView cannot play Ogg reliably on all versions of macOS.
for lang in zh ja en ko; do
  mkdir -p "$dist/voices/$lang"
  for voice in "$assets/audio/voice/$lang/"*.ogg; do
    id=$(basename "$voice" .ogg)
    afconvert -f m4af -d aac "$voice" "$dist/voices/$lang/$id.m4a"
  done
done
for sound in "$assets/audio/"*.ogg; do
  id=$(basename "$sound" .ogg)
  afconvert -f WAVE -d LEI16 "$sound" "$dist/sounds/$id.wav"
done
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if [[ $mode == --smoke-test ]]; then
  "$app/Contents/MacOS/closure-macos-pet"
else
  output="$PWD/build/$name.app"
  if [[ -e "$output" ]]; then mv "$output" "$work/previous.app"; fi
  if ! mv "$app" "$output"; then
    if [[ -d "$work/previous.app" ]]; then mv "$work/previous.app" "$output"; fi
    exit 1
  fi
  echo "$output"
  if [[ $mode == --run ]]; then open "$output"; fi
fi
