// SPDX-License-Identifier: GPL-2.0-or-later
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const [sdk, kernel, initrd, probe, mode] = process.argv.slice(2);
if (!probe) throw new Error("Usage: node --experimental-wasm-jspi run-probe.mjs SDK_NODE_MJS KERNEL_WASM BASE_CPIO CHECK_CLOCK_ELF [--snapshot]");
const { createKernel } = await import(pathToFileURL(resolve(sdk)).href);
const config = {
    kernel: resolve(kernel),
    initrd: resolve(initrd),
    cmdline: "console=hvc0 rdinit=/init kw.user=root selinux_permissive",
    cpus: 2,
    memoryMiB: 384,
    worker: true,
    mounts: { "/fixtures": { "check-clock": await readFile(probe) } },
};

async function run(vm) {
    const result = await vm.exec("/bin/sh", ["-c", "cp /fixtures/check-clock /tmp/check-clock && chmod 755 /tmp/check-clock && /tmp/check-clock"], { timeout: 60000 });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    assert.equal(result.exitCode, 0, "guest clock probe failed");
    return result.stdout;
}

function sample(stdout) {
    assert.match(stdout, /^frequency=1000000000$/m);
    const match = stdout.match(/sample_ticks=(\d+) sample_mono_ns=\[(\d+),(\d+)\]/);
    assert(match, "guest clock sample missing");
    return match.slice(1).map(BigInt);
}

let vm = await createKernel(config);
try {
    const before = await run(vm);
    if (mode === "--snapshot") {
        const saved = await vm.snapshot({ stop: true });
        await sleep(500);
        vm = await createKernel({ ...config, restore: saved });
        const after = await run(vm);
        const [c0, l0, h0] = sample(before);
        const [c1, l1, h1] = sample(after);
        const delta = c1 - c0;
        console.log(`restore_counter_ns=${delta} restore_monotonic_bounds_ns=[${l1 - h0},${h1 - l0}]`);
        assert(delta >= 0n && delta >= l1 - h0 - 1000000n && delta <= h1 - l0 + 1000000n);
    }
} finally {
    await vm.stop();
}
