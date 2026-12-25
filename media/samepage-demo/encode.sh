set -euo pipefail
python film.py | ffmpeg -nostats -loglevel error -y \
  -f rawvideo -s 720x1280 -pix_fmt yuv420p -framerate 24 -i - \
  -f rawvideo -s 720x112 -pix_fmt rgb24 -framerate 24 -i <(python captions.py) \
  -itsoffset 169 -i practice.mkv \
  -filter_complex_threads 1 -filter_complex "[1:v]scale=out_color_matrix=bt709,format=yuv420p[c];[0:v]lutyuv=y='16+216*pow(val/255,1.32)':u='128+0.90*(val-128)':v='128+0.90*(val-128)',unsharp=5:5:0.56:3:3:0[base];[base][c]overlay=0:1104:enable='between(t,9.71,190.9)'[subbed];[subbed][2:v]overlay=eof_action=pass:repeatlast=0:enable='between(n,4056,4379)'[v]" \
  -map '[v]' -an \
  -c:v libx264 -threads 4 -pix_fmt yuv420p -color_primaries bt709 -color_range tv -color_trc bt709 -colorspace bt709 \
  -preset veryfast -crf 14 -maxrate 1480k -bufsize 3100k picture.mp4
python intro.py | ffmpeg -v error -y \
  -f rawvideo -s 720x1280 -pix_fmt yuv420p -framerate 24 -i - \
  -c:v libx264 -threads 4 -color_range tv -colorspace bt709 \
  -preset veryfast -crf 12 -maxrate 1480k -bufsize 3100k -an head.mp4
ffmpeg -v error -y -ss 10.416667 -i picture.mp4 \
  -map 0:v -map_chapters -1 -c copy tail.mp4
printf 'file head.mp4\nduration 10.416667\nfile tail.mp4\n' > parts.txt
ffmpeg -v error -y -f concat -safe 0 -i parts.txt -f f32le -ar 48000 -ac 2 -i mix.raw -i chapters.txt \
  -map 0:v -map 1:a -map_metadata 2 -map_chapters 2 \
  -c:v copy -c:a aac -b:a 192k -movflags +faststart SamePage.mp4
