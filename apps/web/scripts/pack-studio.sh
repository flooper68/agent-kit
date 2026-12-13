#!/bin/sh
# Convert transparent Cycles frames to the small, responsive website assets.
set -eu
out=apps/web/src/components/landing/studio
mkdir -p "$out"
for name in desktop cloud gpu; do
  cwebp -quiet -q 91 "tmp/ak-studio/$name.png" -o "$out/$name.webp"
done
for frame in $(seq 1 25); do
  key=$(printf 'stack-%04d' "$frame")
  if [ "$frame" = 1 ] || [ "$frame" = 25 ]; then
    cwebp -quiet -q 92 "tmp/ak-studio/$key.png" -o "$out/$key.webp"
  else
    cwebp -quiet -resize 800 0 -q 82 "tmp/ak-studio/$key.png" -o "$out/$key.webp"
  fi
done
