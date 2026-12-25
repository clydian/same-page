#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
assets=$(realpath "${1:?Supply the directory containing reference.mp4 and SamePage-Final-Assets.zip}")
(cd "$assets" && sha256sum -c "$here/inputs.sha256")
sha256sum -c "$here/fonts.sha256"
if [[ ${2:-} == --check ]]; then exit 0; fi
out=$(realpath -m "${2:-SamePage.mp4}")
test ! -e "$out" || { echo "Output already exists: $out"; exit 1; }
work=$(mktemp -d "$(dirname "$out")/.samepage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cp "$here"/*.py "$here"/*.json "$here"/chapters.txt "$here"/encode.sh "$work/"
cd "$work"
python -m zipfile -e "$assets/SamePage-Final-Assets.zip" .
python rhythm.py
ffmpeg -v error -i "$assets/reference.mp4" -an -pix_fmt yuvj420p -f rawvideo source.yuv -vn -ac 2 -ar 48000 -f f32le bed.raw
python edit.py
sha256sum -c "$here/mix.sha256"
bash encode.sh
sha256sum SamePage.mp4
python "$here/verify.py" SamePage.mp4
mv -n SamePage.mp4 "$out"
