"""Read the selected member sizes from a ZIP64 IPSW tail fetched with a bounded range."""
import struct
import sys
from pathlib import Path

wanted = {'141-10327-223.dmg.aea', '141-09773-235.dmg.aea', 'Firmware/all_flash/DeviceTree.d27ap.im4p'}
tail = Path(sys.argv[1]).read_bytes()
archive_size = int(sys.argv[2])
record = tail.rindex(b'PK\x06\x06')
_, _, _, _, _, _, _, count, directory_bytes, directory = struct.unpack_from('<4sQ2H2I4Q', tail, record)
pos = directory - (archive_size - len(tail))
if pos < 0:
    raise SystemExit('Tail does not cover the full central directory')
found = {}
for _ in range(count):
    h = struct.unpack_from('<4s6H3I5H2I', tail, pos)
    if h[0] != b'PK\x01\x02':
        raise ValueError('Bad central directory record')
    name_len, extra_len, comment_len = h[10:13]
    start = pos + 46
    name = tail[start:start + name_len].decode()
    extra = tail[start + name_len:start + name_len + extra_len]
    pos = start + name_len + extra_len + comment_len
    if name not in wanted:
        continue
    compressed, original = h[8:10]
    while extra:
        kind, size = struct.unpack_from('<HH', extra)
        values, extra = extra[4:4 + size], extra[4 + size:]
        if kind == 1:
            if original == 0xffffffff:
                original, = struct.unpack_from('<Q', values)
                values = values[8:]
            if compressed == 0xffffffff:
                compressed, = struct.unpack_from('<Q', values)
    found[name] = compressed
    print(f'{name} method={h[4]} compressed={compressed} uncompressed={original} crc32={h[7]:08x}')
if set(found) != wanted:
    raise SystemExit('Missing selected member')
print(f'entries={count} central_directory={directory_bytes} archive={archive_size} selected={sum(found.values())}')
