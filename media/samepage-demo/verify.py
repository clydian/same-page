"""Validate the delivery, optionally against the privately held approved export."""

import hashlib
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(*args):
    return subprocess.check_output(args, text=True)


def verify(movie, approved=None):
    info = json.loads(
        run(
            "ffprobe",
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-show_chapters",
            "-of",
            "json",
            movie,
        )
    )
    streams = {s["codec_type"]: s for s in info["streams"]}
    v, a = streams["video"], streams["audio"]
    require(
        (v["width"], v["height"], v["nb_frames"], v["avg_frame_rate"], v["codec_name"])
        == (720, 1280, "4686", "24/1", "h264"),
        "Unexpected picture layout",
    )
    require(
        (a["sample_rate"], a["channels"], a["codec_name"]) == ("48000", 2, "aac"),
        "Unexpected audio layout",
    )
    require(
        all(abs(float(s["duration"]) - 195.25) < 0.001 for s in (v, a)),
        "Timing mismatch",
    )
    require(int(info["format"]["size"]) < 40000000, "File exceeds delivery limit")
    titles = [
        line[6:]
        for line in Path(__file__).with_name("chapters.txt").read_text().splitlines()
        if line.startswith("title=")
    ]
    require(
        [c["tags"]["title"] for c in info["chapters"]] == titles[1:], "Chapter mismatch"
    )
    audio = run(
        "ffmpeg",
        "-v",
        "error",
        "-i",
        movie,
        "-map",
        "0:a",
        "-c",
        "copy",
        "-f",
        "hash",
        "-",
    ).strip()
    require(
        audio
        == "SHA256=e9937e3249cc4fe7590b632cc6443aed228f9171caf4758d38ef73becb99d385",
        "AAC mismatch. Check encoder build.",
    )
    run("ffmpeg", "-xerror", "-v", "error", "-i", movie, "-f", "null", "-")
    print("Verified 4686 frames, 195.25 s, six chapters and final audio.")
    if approved:
        digest = Path(__file__).with_name("output.sha256").read_text().split()[0]
        require(
            hashlib.sha256(Path(approved).read_bytes()).hexdigest() == digest,
            "Wrong approval reference",
        )
        with tempfile.TemporaryDirectory() as d:
            stats = Path(d) / "ssim.txt"
            run(
                "ffmpeg",
                "-v",
                "error",
                "-i",
                movie,
                "-i",
                approved,
                "-filter_complex",
                f"ssim=stats_file={stats}",
                "-an",
                "-f",
                "null",
                "-",
            )
            scores = [float(x) for x in re.findall(r"All:([0-9.]+)", stats.read_text())]
            require(
                len(scores) == 4686
                and min(scores) > 0.98
                and sum(scores) / len(scores) > 0.998,
                "Picture comparison failed",
            )
            print(
                f"SSIM mean {sum(scores) / len(scores):.6f}, minimum {min(scores):.6f}"
            )


if __name__ == "__main__":
    verify(*sys.argv[1:])
