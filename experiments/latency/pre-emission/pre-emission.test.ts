// SPDX-License-Identifier: MIT
// Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>
import test from "node:test";
import assert from "node:assert/strict";
import {
	JIT_PROFILE_LOOKUP,
	JIT_PROFILE_STORE,
	JitHost,
	MemoryJitTranslationCache,
	type JitTranslationCache,
} from "../../../js/core/jit.ts";

const TYPE = [0x60, 4, 0x7e, 0x7e, 0x7e, 0x7e, 1, 0x7e];
// f(x, cpu, irqp, jl) returns x + env.memory[0].
const MODULE = Uint8Array.from([
	0, 97, 115, 109, 1, 0, 0, 0,
	1, 1 + TYPE.length, 1, ...TYPE,
	2, 15, 1, 3, 101, 110, 118, 6, 109, 101, 109, 111, 114, 121, 2, 0, 0,
	3, 2, 1, 0,
	7, 5, 1, 1, 102, 0, 0,
	10, 12, 1, 10, 0, 0x41, 0, 0x31, 0, 0, 0x20, 0, 0x7c, 0x0b,
]);

function fixture(cache: JitTranslationCache, memoryByte: number) {
	const memory = new WebAssembly.Memory({ initial: 1 });
	const bytes = new Uint8Array(memory.buffer);
	bytes[0] = memoryByte;
	bytes.set(MODULE, 64);
	const profile = Uint8Array.of(0x4b, 0x57, 1, 0, 7, 9, 11, 13);
	bytes.set(profile, 256);
	const stub = new WebAssembly.Instance(new WebAssembly.Module(MODULE), { env: { memory } }).exports.f;
	const table = new WebAssembly.Table({ element: "anyfunc", initial: 4 });
	table.set(1, stub);
	const host = new JitHost({ memory: () => memory, memory64: () => false, translationCache: cache });
	host.attach({ __indirect_function_table: table });
	return { host, memory, profile, table, stub };
}

test("matched profile skips Wasm emission and binds cached bytes to independent state", () => {
	const cache = new MemoryJitTranslationCache(4);
	const first = fixture(cache, 10);
	assert.equal(first.host.profile(256, first.profile.length, 1, JIT_PROFILE_LOOKUP), 0);
	assert.equal(first.host.compile(64, MODULE.length, 1, 1), 0);
	assert.equal(first.host.profile(256, first.profile.length, 1, JIT_PROFILE_STORE), 0);
	assert.equal((first.table.get(1) as (x: bigint, cpu: bigint, irqp: bigint, jl: bigint) => bigint)(7n, 1n, 0n, 0n), 17n);

	const second = fixture(cache, 20);
	new Uint8Array(second.memory.buffer, 64, MODULE.length).fill(0);
	assert.equal(second.host.profile(256, second.profile.length, 1, JIT_PROFILE_LOOKUP), MODULE.length);
	assert.equal((second.table.get(1) as (x: bigint, cpu: bigint, irqp: bigint, jl: bigint) => bigint)(7n, 1n, 0n, 0n), 27n);
	assert.deepEqual(second.host.profileStats, { hits: 1, misses: 0, stores: 0, readErrors: 0, storeErrors: 0 });
	assert.equal(second.host.stats.compiled, 1);

	new Uint8Array(second.memory.buffer)[256 + second.profile.length - 1] ^= 1;
	assert.equal(second.host.profile(256, second.profile.length, 2, JIT_PROFILE_LOOKUP), 0);
	assert.equal(second.host.profileStats.misses, 1);
	second.host.free(1);
	assert.equal(second.table.get(1), second.stub);
});

test("translation cache copies profiles and Wasm payloads", () => {
	const cache = new MemoryJitTranslationCache(1);
	const profile = Uint8Array.of(1, 2, 3);
	const wasm = MODULE.slice();
	cache.store(profile, wasm);
	profile[0] = 9;
	wasm.fill(0);
	assert.deepEqual(cache.lookup(Uint8Array.of(1, 2, 3)), MODULE);
	const returned = cache.lookup(Uint8Array.of(1, 2, 3))!;
	returned.fill(0);
	assert.deepEqual(cache.lookup(Uint8Array.of(1, 2, 3)), MODULE);
	cache.store(Uint8Array.of(4), MODULE);
	assert.equal(cache.lookup(Uint8Array.of(1, 2, 3)), undefined);
});

test("a shared cache view can change after a profile hit", () => {
	const shared = new Uint8Array(new SharedArrayBuffer(MODULE.length));
	shared.set(MODULE);
	const cache = new MemoryJitTranslationCache();
	const guest = fixture({ lookup: () => shared, store: (key, bytes) => cache.store(key, bytes) }, 9);
	assert.equal(guest.host.profile(256, guest.profile.length, 1, JIT_PROFILE_LOOKUP), MODULE.length);
	shared.fill(0);
	guest.host.profile(256, guest.profile.length, 1, JIT_PROFILE_STORE);
	assert.deepEqual(cache.lookup(guest.profile), MODULE);
});
