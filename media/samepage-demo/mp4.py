"""Restore the AVC compressor label and VBV metadata dropped by stream copy."""

import struct
import sys
from pathlib import Path


def restore(path):
    with path.open("r+b") as output:
        header = output.read(4096)
        start = header.index(b"avc1", header.index(b"stsd") + 4)
        end = start + struct.unpack_from(">I", header, start - 4)[0] - 4
        bitrate = header.index(b"btrt", start, end)
        if not (
            start + 78 < bitrate < end <= len(header)
            and header[bitrate - 4 : bitrate] == struct.pack(">I", 20)
        ):
            raise ValueError("Unexpected AVC sample description")
        output.seek(start + 46)
        output.write(struct.pack("32p", b"Lavc61.19.101 libx264"))
        output.seek(bitrate + 4)
        # Fixed source settings: buffer in bytes, peak in bits/s, unspecified average.
        output.write(struct.pack(">III", 3100000 // 8, 1550000, 0))


if __name__ == "__main__":
    restore(Path(sys.argv[1]))
