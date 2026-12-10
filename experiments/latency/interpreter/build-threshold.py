"""Set the JIT threshold on a private copy of the pinned FP16 kernel."""
import hashlib
import sys
from pathlib import Path

if len(sys.argv) != 4:
    sys.exit("Usage: build-threshold.py HOSTED_KERNEL NEW_KERNEL THRESHOLD")
source, output = map(Path, sys.argv[1:3])
threshold = int(sys.argv[3])
if threshold not in {8192, 32768, 131072}:
    raise ValueError("Choose 8192, 32768, or the stock identity control")
data = bytearray(source.read_bytes())
if hashlib.sha256(data).hexdigest() != "14a003075a5055c2d71144f404af56819427cc580b3418e32b3ab773f0a4f75a":
    raise ValueError("Expected the pinned FP16 memory32 kernel")
# llvm-objdump -d on kw_cpu_init, kw_host_reset and jitcore.Jit(...).install.
# The last two constants feed the shift and its overflow check in costShift.
for offset in (0x8d871c, 0x90eaad, 0x9110a0, 0x9110bb):
    if data[offset:offset+4] != bytes.fromhex("41 80 80 08"):
        raise ValueError(f"Unexpected i32.const at {offset:#x}")
    data[offset+1:offset+4] = bytes([
        0x80 | (threshold & 127),
        0x80 | ((threshold >> 7) & 127),
        threshold >> 14,
    ])
with output.open("xb") as file:
    file.write(data)
print(hashlib.sha256(data).hexdigest(), output)
