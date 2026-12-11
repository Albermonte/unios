export function mergeOrders(lists) {
  const merged = [];
  const placed = new Set();
  for (const list of lists) {
    let after = -1;
    for (const number of list) {
      if (placed.has(number)) {
        after = merged.indexOf(number);
        continue;
      }
      merged.splice(++after, 0, number);
      placed.add(number);
    }
  }
  return merged;
}
