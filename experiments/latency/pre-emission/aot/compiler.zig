// SPDX-License-Identifier: GPL-2.0-or-later
const std = @import("std");
const core = @import("emu/kwemu.zig");
const jit = @import("emu/jitcore.zig");
const a64 = @import("a64/run.zig");
const Blocks = @import("a64/tier.zig").Blocks;
const C = @import("a64/jit/emit.zig").C;

pub const panic = std.debug.no_panic;
extern "local_aot" fn publish(key: [*]const u8, key_len: usize, code: [*]const u8, code_len: usize) void;

var storage: [core.cpu_size]u8 align(@alignOf(core.Cpu)) = undefined;
var page: [4096]u8 align(4096) = undefined;
var initialized = false;
var key: [jit.buf_size]u8 = undefined;

export fn aot_init() [*]u8 {
    a64.cpuInit(@ptrCast(&storage));
    initialized = true;
    return &page;
}

export fn aot_translate(pc: u64) u32 {
    if (!initialized or pc & 3 != 0) return 0;
    const cpu: *core.Cpu = @ptrCast(&storage);
    cpu.priv.ops_used = 0;
    const block = &cpu.priv.blocks[core.blockSet(pc)];
    Blocks.decode(cpu, block, pc, @intFromPtr(&page) + (pc & 4095));
    if (!C.profileCandidate(cpu, block)) return 0;
    const key_len = C.profile(cpu, block);
    @memcpy(key[0..key_len], cpu.priv.jit.buf[0..key_len]);
    var limit: usize = block.n;
    const len = C.emitModule(cpu, block, null, &limit) catch return 0;
    if (limit != block.n) return 0;
    publish(&key, key_len, &cpu.priv.jit.buf, len);
    return 1;
}
