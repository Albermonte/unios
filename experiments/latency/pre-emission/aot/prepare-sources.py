#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""Reproduce the browser AOT compiler from the hosted runtime's pinned sources."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess


here = Path(__file__).resolve().parent
repo = here.parents[3]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=Path, help="new source directory")
parser.add_argument("--archives", type=Path, default=repo / ".build/open-sources")
parser.add_argument("--bounded-starts", action="store_true")
parser.add_argument("--refresh-starts", action="store_true")
parser.add_argument("--time-installs", action="store_true")
args = parser.parse_args()
out = args.output.resolve()

pins = json.loads(subprocess.check_output(
    ["node", repo / "experiments/hosted/source-package.mjs", "--inputs"]))
sources = {}
for spec in pins:
    if spec["name"] in ("unkernel", "undroid"):
        archive = args.archives / spec["file"]
        if hashlib.sha256(archive.read_bytes()).hexdigest() != spec["sha256"]:
            parser.error(f"Source digest mismatch for {archive}")
        sources[spec["name"]] = (archive, spec["revision"])

undroid, revision = sources["undroid"]
tbi = subprocess.check_output(["tar", "-xOf", undroid,
    f"undroid-{revision}/patches/unkernel/0001-kwemu-top-byte-ignore.patch"])
out.mkdir(mode=0o700)
subprocess.run(["tar", "-xf", sources["unkernel"][0], "--strip-components", "1", "-C", out], check=True)


def apply(*arguments, patch=None):
    # A caller may stage into .build inside an unrelated checkout.
    subprocess.run(["git", "apply", *arguments], cwd=out, input=patch, check=True,
                   env={**os.environ, "GIT_CEILING_DIRECTORIES": str(out.parent)})


apply("-", patch=tbi)
apply(repo / "experiments/clock/cntvct.patch")
fp16 = repo / "experiments/launchd/kwemu-fp16/cpu.patch"
apply("--exclude=src/a64/tier_tests.zig", fp16)
apply("--include=src/a64/tier_tests.zig", "--unidiff-zero", fp16)
apply(here.parents[1] / "compiler/upstream/clock-fixture.patch")
apply(here.parent / "pre-emission.patch")
apply(here / "build.patch")
apply(here / "portable-helpers.patch")
if args.bounded_starts or args.refresh_starts or args.time_installs:
    apply(here / "hints/runtime.patch")
if args.time_installs:
    apply(here / "hints/install-time.patch")
if args.refresh_starts:
    apply(here / "hints/refresh.patch")
(out / "src/profile_aot.zig").write_bytes((here / "compiler.zig").read_bytes())
