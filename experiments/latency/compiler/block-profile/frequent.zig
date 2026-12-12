// SPDX-License-Identifier: GPL-2.0-or-later
const std = @import("std");

/// Four Space-Saving entries per set. Triples contain PC, estimated entries and maximum overcount.
pub fn add(table: []u64, pc: u64, weight: u64) void {
    const sets = table.len / 12;
    const hash = (pc >> 2) *% 0x9e3779b97f4a7c15;
    const start = (@as(usize, @truncate(hash >> 32)) & (sets - 1)) * 12;
    const bucket = table[start..][0..12];
    var victim: usize = 0;
    for (0..4) |i| {
        const index = i * 3;
        if (bucket[index + 1] != 0 and bucket[index] == pc) {
            bucket[index + 1] += weight;
            return;
        }
        if (bucket[index + 1] < bucket[victim + 1]) victim = index;
    }
    const overcount = bucket[victim + 1];
    bucket[victim..][0..3].* = .{ pc, overcount + weight, overcount };
}

test "a64 tier: weighted block profile bounds survive collisions" {
    var table = [_]u64{0} ** 12;
    var exact = [_]u64{0} ** 11;
    for (0..2000) |i| {
        const index = if (i % 3 == 0) 0 else (i * 13 + i / 7) % exact.len;
        const weight = i % 23 + 1;
        add(&table, index * 4, weight);
        exact[index] += weight;
    }
    var estimate_sum: u64 = 0;
    var exact_sum: u64 = 0;
    for (exact) |v| exact_sum += v;
    for (0..4) |i| {
        const row = table[i * 3 ..][0..3];
        const count = exact[@intCast(row[0] / 4)];
        try std.testing.expect(row[1] >= count and row[1] - row[2] <= count);
        estimate_sum += row[1];
    }
    try std.testing.expectEqual(exact_sum, estimate_sum);
}
