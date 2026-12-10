"""Build the freestanding AArch64 probe and add it to base.cpio."""
from pathlib import Path
import struct
import subprocess

HERE = Path(__file__).resolve().parent

def run(*args):
    return subprocess.check_output(args, cwd=HERE, text=True)

run('clang', '--target=aarch64-linux-gnu', '-O2', '-mgeneral-regs-only',
    '-ffreestanding', '-fno-stack-protector', '-fno-unwind-tables',
    '-fno-asynchronous-unwind-tables', '-c', 'guest.c', '-o', 'guest.o')
if 'There are no relocations' not in run('llvm-readelf', '-r', 'guest.o'):
    raise ValueError('Guest probe must compile without relocations')
symbols = run('llvm-readelf', '-s', 'guest.o')
entry, = [line.split()[1] for line in symbols.splitlines() if line.endswith(' _start')]
if int(entry, 16) != 0:
    raise ValueError('Expected _start at beginning of .text')
run('llvm-objcopy', '-O', 'binary', '--only-section=.text', 'guest.o', 'guest.text')

# The executable has one read/execute segment at a page-aligned address.
code = (HERE / 'guest.text').read_bytes()
base = 0x400000
ident = b'\x7fELF\x02\x01\x01' + bytes(9)
header = struct.pack('<16sHHIQQQIHHHHHH', ident, 2, 183, 1, base, 64, 0,
                     0, 64, 56, 2, 0, 0, 0)
segment = struct.pack('<IIQQQQQQ', 1, 5, 4096, base, base, len(code), len(code), 4096)
stack = struct.pack('<IIQQQQQQ', 0x6474e551, 6, 0, 0, 0, 0, 0, 16)
elf = (header + segment + stack).ljust(4096, b'\0') + code

def align(size):
    return (size + 3) & ~3

def archive_entry(name, data, mode, inode):
    name = name.encode() + b'\0'
    fields = [inode, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name), 0]
    header = ('070701' + ''.join(f'{value:08x}' for value in fields)).encode() + name
    return header.ljust(align(len(header)), b'\0') + data.ljust(align(len(data)), b'\0')

archive = (HERE / 'base.cpio').read_bytes()
pos = 0
while archive[pos:pos + 6] == b'070701':
    size = int(archive[pos + 54:pos + 62], 16)
    namesize = int(archive[pos + 94:pos + 102], 16)
    name = archive[pos + 110:pos + 110 + namesize - 1]
    if name == b'TRAILER!!!':
        break
    pos = align(pos + 110 + namesize) + align(size)
else:
    raise ValueError('Missing newc trailer')

(HERE / 'probe.cpio').write_bytes(
    archive[:pos] + archive_entry('clock-probe', elf, 0o100755, 0xff000001)
    + archive_entry('TRAILER!!!', b'', 0, 0))
