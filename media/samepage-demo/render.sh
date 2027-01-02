#!/usr/bin/env bash
# Run in a fresh directory. The ZIP and output must both live outside the checkout.
set -euo pipefail
if [[ $# != 2 && ( $# != 3 || ${3:-} != --compose ) ]]; then
  echo "Usage: bash render.sh /path/to/Hepu-Production.zip /path/to/Hepu.mp4|--check [--compose]" >&2
  exit 2
fi
D=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$D/../.." && pwd -P)
archive=$(realpath -e -- "$1")
[[ -f "$archive" && "$archive" != "$repo/"* ]] || { echo "Keep the archive outside Git." >&2; exit 2; }
expected=$(cut -d ' ' -f1 "$D/inputs.sha256")
printf '%s  %s\n' "$expected" "$archive" | sha256sum -c -
sha256sum -c "$D/fonts.sha256"
python -c 'import numpy, PIL; print("numpy", numpy.__version__, "Pillow", PIL.__version__)'
ffmpeg -version | sed -n '1p'
command -v ffprobe
[[ "$2" != --check ]] || exit 0
target=$(realpath -m -- "$2")
[[ "$target" != "$repo/"* && ! -e "$target" && ! -L "$2" ]] || { echo "Use a new file outside Git." >&2; exit 2; }
tmp=$(mktemp -d "$(dirname "$target")/.samepage.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
python -m zipfile -e "$archive" "$tmp"
cd "$tmp"
out="$tmp/Hepu.mp4"
if [[ ${3:-} == --compose ]]; then
  python "$D/film.py" | \
  ffmpeg -v error -y -f rawvideo -pix_fmt rgb24 -s 720x1280 -r 24 -i - -f f32le -ar 48000 -ac 2 -i sound.f32 -i "$D/chapters.txt" \
  -map 0:v -map 1:a -map_metadata 2 -map_chapters 2 -filter_threads 2 -vf scale=out_color_matrix=bt709 \
  -c:v libx264 -threads 4 -preset veryfast -crf 14 -maxrate 1550k -bufsize 3100k \
  -colorspace bt709 -color_primaries bt709 -color_trc bt709 -pix_fmt yuv420p -c:a aac -b:a 192k -movflags faststart "$out"
  ffmpeg -v error -xerror -i "$out" -f null -
else
  ffmpeg -v error -i picture.mp4 -f f32le -ar 48000 -ac 2 -i sound.f32 -i "$D/chapters.txt" \
    -map 0:v -map 1:a -map_metadata 2 -map_chapters 2 -c:v copy -c:a aac -b:a 192k -movflags faststart "$out"
  python "$D/mp4.py" "$out"
  python "$D/verify.py" "$out"
fi
ln -T -- "$out" "$target"
echo "$target"
