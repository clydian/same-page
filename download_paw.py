from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen, Request
import csv
import json
import time
import zlib

root = Path(__file__).resolve().parent
source = root / 'paw'
url = 'https://zenodo.org/api/records/21777039/files/PawChorale-1.0.0-full-200-works.zip/content'
index = json.loads((source / 'docs/data/zenodo-zip-index.json').read_text())
with (source / 'rights/source_rights_manifest.csv').open() as manifest:
    ids = [row['song_id'] for row in csv.DictReader(manifest) if row['rights_review_status'] in {
        'public_domain_marker', 'redistributable_cpdl_terms',
    }]
dest = root / 'paw-xml'
dest.mkdir(exist_ok=True)

def download(song_id):
    output = dest / f'{song_id}.xml'
    member = f'songs/{song_id}/choral_music_score.xml'
    offset, compressed, size, method, crc = index[member]
    if output.exists() and zlib.crc32(output.read_bytes()) == crc:
        return
    end = offset + compressed - 1
    for attempt in range(3):
        try:
            with urlopen(Request(url, headers={'Range': f'bytes={offset}-{end}'}), timeout=16) as response:
                if response.status != 206 or not response.headers['Content-Range'].startswith(f'bytes {offset}-'):
                    raise ValueError('Unexpected byte range')
                data = response.read()
            if len(data) != compressed or method != 8:
                raise ValueError("Unexpected ZIP entry")
            decoded = zlib.decompress(data, -15)
            if len(decoded) != size or zlib.crc32(decoded) != crc:
                raise ValueError('ZIP member checksum mismatch')
            output.write_bytes(decoded)
            return
        except Exception as exc:
            if attempt == 2:
                return f'{song_id}: {exc}'
            time.sleep(attempt + 1)

with ThreadPoolExecutor(max_workers=3) as pool:
    failures = [error for error in pool.map(download, ids) if error]
print(f'{len(ids) - len(failures)}/{len(ids)}')
print('\n'.join(failures))
if failures:
    raise SystemExit(1)
