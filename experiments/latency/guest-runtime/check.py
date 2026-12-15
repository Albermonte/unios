#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the release and patched Mach message paths with checked host allocations."""

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent


def extract(source, start, end):
    pos = source.index(start)
    return source[pos:source.index(end, pos)]


def check(work, patched):
    source = (work / "kernel/ipc.cpp").read_text()
    functions = [
        ("enum : uint8_t {  // right types", "struct NotifyRef"),
        ("void destroy_msg(Msg* m) {", "void enqueue(uint32_t id, Msg* m) {"),
        ("uint8_t result_type(", "// Takes a right"),
        ("uint32_t trailer_size(", "// The registration reply"),
        ("void finish_copyout_msg(", "uint32_t ready_port("),
    ]
    (work / "ipc.inc").write_text("\n".join(extract(source, *markers) for markers in functions))
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++20", "-O1", "-Wall", "-Wextra", "-Werror",
                    "-fsanitize=address,undefined", "-fno-sanitize-recover=all", "-I", str(work),
                    f"-DPATCHED={int(patched)}", str(here / "check.cpp"), "-o", str(work / "check")],
                   check=True)
    subprocess.run([str(work / "check")], check=True)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python3 check.py /path/to/release/src")
    src = Path(sys.argv[1]).resolve() / "kernel"
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        (work / "kernel").mkdir()
        shutil.copyfile(src / "ipc.cpp", work / "kernel/ipc.cpp")
        check(work, False)
        subprocess.run(["git", "apply", str(here / "compact-ipc.patch")], cwd=work, check=True)
        check(work, True)
