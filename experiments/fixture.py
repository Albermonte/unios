from pathlib import Path
from struct import pack_into, pack

here = Path(__file__).parent
root = here / 'root'
cache = root / 'System/Cryptexes/OS/System/Library/Caches/com.apple.dyld/dyld_shared_cache_arm64e'
cache.parent.mkdir(parents=True, exist_ok=True)
b = bytearray(0x4000)
b[:16] = b'dyld_v1  arm64e\0'
pack_into('<II', b, 0x10, 0x200, 1)
pack_into('<Q', b, 0xe8, 0x4000)
pack_into('<QQQII', b, 0x200, 0x180000000, 0x4000, 0, 1, 1)
cache.write_bytes(b)

def macho(path, file_type, base, text):
    start = 0x400
    segment = pack('<II16sQQQQIIII', 0x19, 72, b'__TEXT', base, 0x4000, 0, 0x4000, 7, 5, 0, 0)
    thread_state = pack('<IIII34Q', 5, 288, 6, 68, *([0]*32), base + start, 0)
    commands = segment + thread_state
    header = pack('<8I', 0xfeedfacf, 0x0100000c, 0, file_type, 2, len(commands), 0, 0)
    b = bytearray(0x4000)
    b[:len(header+commands)] = header+commands
    b[start:start+len(text)] = text
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b)

macho(root / 'usr/lib/dyld', 7, 0, (here / 'dyld.bin').read_bytes())
macho(root / 'probe', 2, 0x100000000, (here / 'guest.bin').read_bytes())
