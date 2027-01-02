"""Reject any export that differs from the approved private master."""

import hashlib
import subprocess
import sys
from pathlib import Path

path = Path(sys.argv[1]).resolve(strict=True)
expected = Path(__file__).with_name("output.sha256").read_text().split()[0]
with path.open("rb") as stream:
    actual = hashlib.file_digest(stream, "sha256").hexdigest()
if actual != expected:
    sys.exit(
        f"Export SHA-256 mismatch: {actual}. Check pinned dependencies and FFmpeg build."
    )
subprocess.run(
    ["ffmpeg", "-v", "error", "-xerror", "-i", str(path), "-f", "null", "-"], check=True
)
print(f"Verified {actual}  {path.name} (4722 frames, 196.75 s)")
