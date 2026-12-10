// SPDX-License-Identifier: GPL-2.0-or-later
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

if (isMainThread) {
    const module = await WebAssembly.compile(await readFile(process.argv[2]));
    const limits = process.argv.includes("--memory32")
        ? { initial: 512, maximum: 512 }
        : { address: "i64", initial: 512n, maximum: 512n };
    const memory = new WebAssembly.Memory({ ...limits, shared: true });
    const workers = [];
    async function read(id, sample) {
        const worker = workers[id];
        const reply = once(worker, "message");
        worker.postMessage(sample);
        return (await reply)[0];
    }
    try {
        for (const id of [0, 1]) {
            const worker = new Worker(new URL(import.meta.url), { workerData: { module, memory, id } });
            workers.push(worker);
            await once(worker, "message");
        }
        // Only one worker executes at a time, as with one migrating guest thread.
        const before = process.hrtime.bigint();
        const first = await read(0, null);
        assert(before <= first && first <= process.hrtime.bigint());
        await sleep(60);
        const resume = process.hrtime.bigint();
        const second = await read(1, null);
        assert(resume <= second && second <= process.hrtime.bigint());
        const elapsed = second - first;
        assert(elapsed >= 50_000_000n, `60 ms sleep advanced the counter by ${elapsed} ticks`);
        // Force a stale sample in the other worker and check the shared high-water mark.
        assert.equal(await read(0, second - 250n), second);
        assert.equal(await read(1, second + 1000n), second + 1000n);
        console.log(`workers=2 sleep_counter_ns=${elapsed} stale_worker_sample_clamped=true`);
    } finally {
        await Promise.all(workers.map(worker => worker.terminate()));
    }
} else {
    const { module, memory, id } = workerData;
    let sample = null;
    const instance = await WebAssembly.instantiate(module, {
        env: { memory, clock_ns: () => sample ?? process.hrtime.bigint() },
    });
    instance.exports.setup_cpu(id);
    parentPort.postMessage("ready");
    parentPort.on("message", value => {
        sample = value;
        parentPort.postMessage(instance.exports.read_counter(id));
    });
}
