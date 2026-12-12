#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Make a private site copy tied to one experimental kernel."""
import hashlib
import json
from pathlib import Path
import shutil
import sys


ikernel = sys.argv[1:2] == ["--ikernel"]
site, kernel, output = map(Path, sys.argv[2:] if ikernel else sys.argv[1:])
asset = "ikernel" if ikernel else "kernel.wasm"
data = kernel.read_bytes()
if ikernel:
    if not data.startswith(b"\x7fELF\x02\x01") or data[18:20] != b"\xb7\x00":
        raise SystemExit("Expected a little-endian ARM64 ELF")
elif not data.startswith(b"\0asm\x01\0\0\0"):
    raise SystemExit("Expected an uncompressed Wasm kernel")

config = json.loads((site / "runtime.json").read_text())
digest = hashlib.sha256(data).hexdigest()
for key in ("buildId", "translationBuildId"):
    if key in config:
        config[key] = hashlib.sha256((config[key] + digest).encode()).hexdigest()

shutil.copytree(site, output, symlinks=True)
(output / asset).unlink()
(output / "runtime.json").unlink()
(output / asset).write_bytes(data)
(output / "runtime.json").write_text(json.dumps(config) + "\n")
print(digest, config["buildId"])
