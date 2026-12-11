// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createJitHost, createProfileCache } from "../../../test/kwemu-jit-host.mjs";

const prefix = resolve(process.argv[2] ?? "zig-out");
const guest = resolve(process.argv[3] ?? join(prefix, "guest/a64/hello.elf"));
const pairs = Number(process.argv[4] ?? 7);
const module = await WebAssembly.compile(await readFile(join(prefix, "bin/kwemu-harness-jit.wasm")));
const image = await readFile(guest);

async function run(cache, hostOptions = {}) {
	let memory;
	let stdout = "", stderr = "";
	const jit = createJitHost({ eager: true, profileCache: cache, ...hostOptions });
	const instance = await WebAssembly.instantiate(module, {
		env: {
			host_write(fd, ptr, len) {
				const text = new TextDecoder().decode(new Uint8Array(memory.buffer, Number(ptr), Number(len)));
				if (fd === 2) stderr += text;
				else stdout += text;
			},
			host_now_ns: () => Number(process.hrtime.bigint()),
		},
		unkernel: jit.imports,
	});
	memory = instance.exports.memory;
	jit.attach(instance.exports);
	const args = new TextEncoder().encode(`${guest}\0x\0y z\0`);
	const ptr = Number(instance.exports.kwh_buf(BigInt(image.length + args.length)));
	assert.ok(ptr > 0);
	new Uint8Array(memory.buffer, ptr, image.length).set(image);
	new Uint8Array(memory.buffer, ptr + image.length, args.length).set(args);
	const start = performance.now();
	const status = instance.exports.kwh_run(BigInt(image.length), BigInt(args.length), 1);
	const wallMs = performance.now() - start;
	assert.deepEqual(jit.stats.errors, []);
	return { status, stdout, stderr, wallMs, stats: { ...jit.stats, compileNs: Number(jit.stats.compileNs) } };
}

const rows = [];
for (let pair = 0; pair < pairs; pair++) {
	const cache = createProfileCache(512);
	const first = await run(cache);
	const second = await run(cache);
	assert.equal(second.status, first.status);
	assert.equal(second.stdout, first.stdout);
	assert.ok(first.stats.profileMisses > 0 && first.stats.profileStores > 0, JSON.stringify(first.stats));
	assert.ok(second.stats.profileHits > 0, JSON.stringify(second.stats));
	assert.ok(second.stats.compiles < first.stats.compiles, JSON.stringify({ first: first.stats, second: second.stats }));
	rows.push({ pair, cacheEntries: cache.size, first: { wallMs: first.wallMs, stats: first.stats }, second: { wallMs: second.wallMs, stats: second.stats } });
}
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const invalidationCache = createProfileCache(512);
const baseCaps = await run(invalidationCache, { chain: false });
const changedCaps = await run(invalidationCache, { chain: true });
assert.equal(changedCaps.stats.profileHits, 0, JSON.stringify(changedCaps.stats));
assert.ok(changedCaps.stats.profileMisses > 0);
console.log(JSON.stringify({ guest, pairs, rows, invalidation: {
	base: { hits: baseCaps.stats.profileHits, misses: baseCaps.stats.profileMisses },
	changedChain: { hits: changedCaps.stats.profileHits, misses: changedCaps.stats.profileMisses },
}, medians: {
	firstWallMs: median(rows.map(row => row.first.wallMs)),
	secondWallMs: median(rows.map(row => row.second.wallMs)),
	firstCompileMs: median(rows.map(row => row.first.stats.compileNs / 1e6)),
	secondCompileMs: median(rows.map(row => row.second.stats.compileNs / 1e6)),
	emissionsAvoided: median(rows.map(row => row.first.stats.compiles - row.second.stats.compiles)),
	profileHits: median(rows.map(row => row.second.stats.profileHits)),
} }));
