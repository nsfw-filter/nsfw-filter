#!/bin/sh
# Regenerates held.gif and the APNG, WebP and AVIF fixtures: the same three 96x96 frames as
# animated.gif (red, green, blue, 500ms each). Needs ImageMagick, ffmpeg built
# with libsvtav1, and img2webp from libwebp.
set -e
cd "$(dirname "$0")"
tmp=$(mktemp -d)
magick -size 96x96 xc:'#ff0000' "$tmp/f0.png"
magick -size 96x96 xc:'#00ff00' "$tmp/f1.png"
magick -size 96x96 xc:'#0000ff' "$tmp/f2.png"
# rgb24: ffmpeg's APNG muxer rejects frames with differing palettes.
ffmpeg -y -loglevel error -framerate 2 -i "$tmp/f%d.png" -pix_fmt rgb24 -plays 0 -f apng animated.apng
ffmpeg -y -loglevel error -framerate 2 -i "$tmp/f%d.png" -c:v libsvtav1 -pix_fmt yuv420p -svtav1-params keyint=1 animated.avif
# Red held for three frames, then blue: two distinct pictures in four frames.
magick -delay 50 "$tmp/f0.png" "$tmp/f0.png" "$tmp/f0.png" "$tmp/f2.png" -loop 0 held.gif
img2webp -loop 0 -lossless -d 500 "$tmp/f0.png" "$tmp/f1.png" "$tmp/f2.png" -o animated.webp
rm -r "$tmp"
