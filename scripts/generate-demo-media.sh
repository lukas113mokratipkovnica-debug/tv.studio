#!/usr/bin/env bash
# Generates the original demo videos, posters, and backdrops into var/demo-build/ and
# imports them into the catalog. Existing generated files are reused, so repeat runs
# are fast and never touch your own titles, accounts, or analytics.
#
# Usage (from the repository root): ./scripts/generate-demo-media.sh
#   --media-only   only render the files (used by the Dockerfile; no import, no API needed)
# DEMO_BUILD_DIR overrides the output folder (default var/demo-build).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="${DEMO_BUILD_DIR:-$ROOT/var/demo-build}"
API="$ROOT/server/build/milf-studios-api"
MEDIA_ONLY=false
[ "${1:-}" = "--media-only" ] && MEDIA_ONLY=true

for tool in ffmpeg ffprobe; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Error: $tool is required. Install it with: sudo apt-get install -y ffmpeg" >&2; exit 1; }
done
if [ "$MEDIA_ONLY" = false ] && [ ! -x "$API" ]; then
  echo "Error: build the API first (./scripts/bootstrap.sh does this)." >&2
  exit 1
fi

find_font() {
  local pattern="$1" fallback
  if command -v fc-match >/dev/null 2>&1; then
    local found
    found="$(fc-match -f '%{file}' "$pattern" 2>/dev/null || true)"
    if [ -n "$found" ] && [ -f "$found" ]; then echo "$found"; return; fi
  fi
  for fallback in /usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf \
                  /System/Library/Fonts/Supplemental/Arial.ttf /Library/Fonts/Arial.ttf; do
    if [ -f "$fallback" ]; then echo "$fallback"; return; fi
  done
  echo "Error: no font found. Install one with: sudo apt-get install -y fonts-dejavu-core fontconfig" >&2
  exit 1
}
FONT_BOLD="$(find_font 'sans:bold')"
FONT_REGULAR="$(find_font 'sans')"

# make_video OUTPUT SECONDS COLOR0 COLOR1 GRADIENT_TYPE "Big title" "Second line" "Corner label" TONE_HZ
make_video() {
  local out="$1" seconds="$2" c0="$3" c1="$4" kind="$5" title="$6" subtitle="$7" corner="$8" tone="$9"
  [ -f "$out" ] && return 0
  local dir; dir="$(dirname "$out")"
  local stem; stem="$(basename "$out" .mp4)"
  printf '%s' "$title" > "$dir/.$stem-title.txt"
  printf '%s' "$subtitle" > "$dir/.$stem-subtitle.txt"
  printf '%s' "$corner" > "$dir/.$stem-corner.txt"
  printf '%s' "MILF Studios demo" > "$dir/.$stem-brand.txt"
  echo "Generating $(basename "$dir")/$(basename "$out") (${seconds}s)"
  ffmpeg -nostdin -hide_banner -loglevel error -y \
    -f lavfi -i "gradients=s=1280x720:r=24:d=${seconds}:c0=${c0}:c1=${c1}:c2=0x080E16:nb_colors=3:speed=0.02:type=${kind}" \
    -f lavfi -i "color=c=0x8EDFFF:s=40x40:r=24:d=${seconds}" \
    -f lavfi -i "sine=frequency=${tone}:sample_rate=48000:duration=${seconds}" \
    -filter_complex "\
[0:v][1:v]overlay=x='mod(t*150\,W-40)':y=H-110[moving];\
[moving]drawtext=fontfile=${FONT_REGULAR}:textfile=${dir}/.${stem}-brand.txt:fontsize=28:fontcolor=0x8EDFFF:x=(w-tw)/2:y=h/2-130:enable='lt(t,6)',\
drawtext=fontfile=${FONT_BOLD}:textfile=${dir}/.${stem}-title.txt:fontsize=76:fontcolor=0xEFF8FF:x=(w-tw)/2:y=h/2-60:enable='lt(t,6)',\
drawtext=fontfile=${FONT_REGULAR}:textfile=${dir}/.${stem}-subtitle.txt:fontsize=36:fontcolor=0xEFF8FF:x=(w-tw)/2:y=h/2+50:enable='lt(t,6)',\
drawtext=fontfile=${FONT_REGULAR}:textfile=${dir}/.${stem}-corner.txt:fontsize=26:fontcolor=0xEFF8FF:x=40:y=40:enable='gte(t,6)',\
drawtext=fontfile=${FONT_REGULAR}:text='%{pts\:hms}':fontsize=28:fontcolor=0xEFF8FF:box=1:boxcolor=0x080E16@0.6:boxborderw=8:x=w-tw-40:y=40[v];\
[2:a]volume=0.06[a]" \
    -map "[v]" -map "[a]" -c:v libx264 -preset veryfast -crf 26 -pix_fmt yuv420p -profile:v high \
    -force_key_frames "expr:gte(t,n_forced*2)" -c:a aac -b:a 96k -ac 2 -movflags +faststart "$out.tmp.mp4"
  mv "$out.tmp.mp4" "$out"
  rm -f "$dir/.$stem-"*.txt
}

# make_image OUTPUT WIDTH HEIGHT COLOR0 COLOR1 GRADIENT_TYPE "Title or empty" "Tagline or empty" [COLOR2]
# Images without a title are cinematic stills (backdrops) with grain and a vignette.
make_image() {
  local out="$1" w="$2" h="$3" c0="$4" c1="$5" kind="$6" title="$7" tagline="$8" c2="${9:-0x080E16}"
  [ -f "$out" ] && return 0
  local dir; dir="$(dirname "$out")"
  local stem; stem="$(basename "$out" .jpg)"
  local filters="noise=alls=7:allf=u,vignette=angle=PI/5"
  if [ -n "$title" ]; then
    printf '%s' "$title" > "$dir/.$stem-title.txt"
    printf '%s' "$tagline" > "$dir/.$stem-tagline.txt"
    local size=$(( w / 13 ))
    filters="drawtext=fontfile=${FONT_BOLD}:textfile=${dir}/.${stem}-title.txt:fontsize=${size}:fontcolor=0xEFF8FF:x=(w-tw)/2:y=h*0.62,\
drawtext=fontfile=${FONT_REGULAR}:textfile=${dir}/.${stem}-tagline.txt:fontsize=$(( size / 2 )):fontcolor=0x8EDFFF:x=(w-tw)/2:y=h*0.62+${size}*1.5,\
drawtext=fontfile=${FONT_REGULAR}:text='MILF Studios':fontsize=$(( size / 2 )):fontcolor=0xEFF8FF@0.8:x=(w-tw)/2:y=h*0.08"
  fi
  ffmpeg -nostdin -hide_banner -loglevel error -y \
    -f lavfi -i "gradients=s=${w}x${h}:c0=${c0}:c1=${c1}:c2=${c2}:nb_colors=3:type=${kind}:seed=7" \
    -vf "$filters" -frames:v 1 -q:v 3 "$out"
  rm -f "$dir/.$stem-"*.txt
}

prepare() {
  local id="$1"
  mkdir -p "$BUILD/$id"
  # -p keeps timestamps so the importer can tell that nothing changed.
  cp -p "$ROOT/demo/$id/"*.json "$ROOT/demo/$id/"*.vtt "$BUILD/$id/"
}

prepare the-glass-harbor
D="$BUILD/the-glass-harbor"
make_video "$D/video.mp4" 60 0x0b2a3f 0x1f6f8b radial "The Glass Harbor" "A MILF Studios original film" "The Glass Harbor" 220
make_image "$D/poster.jpg" 1000 1500 0x0b2a3f 0x1f6f8b radial "The Glass Harbor" "Some lights wait for you"
make_image "$D/backdrop.jpg" 1920 1080 0x2a8fb0 0x8edfff radial "" "" 0x0b2a3f

prepare midnight-orchard
D="$BUILD/midnight-orchard"
make_video "$D/video.mp4" 36 0x1d1238 0x3c2a6b linear "Midnight Orchard" "Until sunrise" "Midnight Orchard" 262
make_image "$D/poster.jpg" 1000 1500 0x1d1238 0x3c2a6b linear "Midnight Orchard" "Until sunrise"
make_image "$D/backdrop.jpg" 1920 1080 0x4b3a8b 0xa58fe0 linear "" "" 0x1d1238

prepare paper-lanterns
D="$BUILD/paper-lanterns"
make_video "$D/video.mp4" 30 0x123b3a 0x2f7d6d circular "Paper Lanterns" "The longest night" "Paper Lanterns" 330
make_image "$D/poster.jpg" 1000 1500 0x123b3a 0x2f7d6d circular "Paper Lanterns" "Follow the light"
make_image "$D/backdrop.jpg" 1920 1080 0x3f8d7d 0xbfeee0 circular "" "" 0x123b3a

prepare northbound-signal
D="$BUILD/northbound-signal"
make_video "$D/s01e01.mp4" 40 0x0d2033 0x2d5b8a spiral "Northbound Signal" "Episode 1: Static on the Line" "S1 E1  Static on the Line" 196
make_video "$D/s01e02.mp4" 40 0x2b1630 0x8a2d5b spiral "Northbound Signal" "Episode 2: The Relay Tower" "S1 E2  The Relay Tower" 247
make_image "$D/poster.jpg" 1000 1500 0x0d2033 0x2d5b8a spiral "Northbound Signal" "A new series"
make_image "$D/backdrop.jpg" 1920 1080 0x3d6b9a 0x9cc8f0 spiral "" "" 0x0d2033

prepare quiet-hours
D="$BUILD/quiet-hours"
make_video "$D/s01e01.mp4" 30 0x2a2410 0x6b5a2a linear "Quiet Hours" "Episode 1: The Night Desk" "S1 E1  The Night Desk" 175
make_video "$D/s01e02.mp4" 30 0x10262a 0x2a6b5a linear "Quiet Hours" "Episode 2: Last Call" "S1 E2  Last Call" 294
make_image "$D/poster.jpg" 1000 1500 0x2a2410 0x6b5a2a linear "Quiet Hours" "Midnight to dawn"
make_image "$D/backdrop.jpg" 1920 1080 0x7b6a3a 0xe8c87a linear "" "" 0x2a2410

if [ "$MEDIA_ONLY" = true ]; then
  echo "Demo media rendered in $BUILD."
  exit 0
fi
for id in the-glass-harbor midnight-orchard paper-lanterns northbound-signal quiet-hours; do
  "$API" import "$BUILD/$id"
done
echo "Demo catalog is ready."
