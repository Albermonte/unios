// SPDX-License-Identifier: GPL-2.0-or-later
const ops = @import("ops.zig");
const profile = @import("predecode-profile.zig");

const Word = extern struct {
    lo: u64,
    imm: u64,
    raw: u32,
    ends: bool,
};
const Page = [1024]Word;

fn compilePage(comptime page_number: usize) Page {
    @setEvalBranchQuota(500_000);
    var result: Page = undefined;
    for (profile.words[page_number], 0..) |raw, i| {
        const d = ops.decode(raw, profile.pages[page_number] + 4 * i);
        result[i] = .{ .raw = raw, .lo = d.lo, .imm = d.imm, .ends = d.ends };
    }
    return result;
}

const compiled = blk: {
    @setEvalBranchQuota(500_000 * (1 + profile.pages.len));
    var table: [profile.pages.len]Page = undefined;
    for (0..table.len) |i| table[i] = compilePage(i);
    break :blk table;
};

fn bucket(page: u64) usize {
    return @truncate(((page >> 12) *% 0x9e3779b97f4a7c15) >> 54);
}

const index = blk: {
    @setEvalBranchQuota(100_000);
    var table: [1024]u16 = @splat(0);
    if (profile.pages.len >= table.len) @compileError("profile exceeds page index capacity");
    for (profile.pages, 0..) |address, i| {
        if (address & 4095 != 0 or (i != 0 and profile.pages[i - 1] >= address))
            @compileError("profile pages must be aligned, unique and sorted");
        var slot = bucket(address);
        while (table[slot] != 0) slot = (slot + 1) & (table.len - 1);
        table[slot] = @intCast(i + 1);
    }
    break :blk table;
};

pub fn lookup(pc: u64) ?*const Page {
    if (pc & 3 != 0) return null;
    const base = pc & ~@as(u64, 4095);
    var slot = bucket(base);
    while (index[slot] != 0) {
        const i = index[slot] - 1;
        if (profile.pages[i] == base) return &compiled[i];
        slot = (slot + 1) & (index.len - 1);
    }
    return null;
}

pub inline fn decode(page: ?*const Page, inst: u32, pc: u64) ops.Decoded {
    if (page) |p| {
        const entry = &p[(pc & 4095) >> 2];
        if (entry.raw == inst) return .{ .lo = entry.lo, .imm = entry.imm, .ends = entry.ends };
    }
    return ops.decode(inst, pc);
}

test "a64 tier: profiled decode matches the live decoder including changed words" {
    const t = @import("std").testing;
    for (profile.pages, 0..) |base, i| {
        const page = lookup(base) orelse return error.PageMissing;
        for (profile.words[i], 0..) |raw, j| {
            const pc = base + j * 4;
            try t.expectEqual(ops.decode(raw, pc), decode(page, raw, pc));
            const different = raw ^ 0x80000001;
            try t.expectEqual(ops.decode(different, pc), decode(page, different, pc));
        }
    }
    try t.expectEqual(@as(?*const Page, null), lookup(1));
}
