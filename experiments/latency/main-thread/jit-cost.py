"""Generate private SDK variants using the pinned translator's existing cost feedback."""
import re
import sys
from pathlib import Path

site = Path(sys.argv[1])
sdk = site / "sdk"
source = (sdk / "web.mjs").read_text()
for cost in (1, 2):
    variant, count = re.subn(r"let e=(?:d|pl)\(`KW_JIT_COST`\);",
                             f"let e=`{cost}`;this.stats.testJitCost={cost};", source)
    if count != 3:
        raise ValueError(f"Expected main worker and both secondary-worker embeddings, found {count}")
    (sdk / f"web-cost-{cost}.mjs").write_text(variant)

boot = site / "boot.mjs"
text = boot.read_text()
original = "import { createKernel, encodeSnapshot, decodeSnapshot } from '/sdk/web.mjs';"
if text.count(original) != 1:
    raise ValueError("Unexpected boot SDK import")
replacement = """const testJitCost = new URLSearchParams(location.search).get('jitCost');
const sdkPath = testJitCost === '1' || testJitCost === '2' ? '/sdk/web-cost-' + testJitCost + '.mjs' : '/sdk/web.mjs';
const { createKernel, encodeSnapshot, decodeSnapshot } = await import(sdkPath);"""
stats = """
export async function compilerCounters() {
  const prior = activeVM.stats().jit;
  const start = performance.now();
  do {
    await new Promise(resolve => setTimeout(resolve, 25));
    const stats = activeVM.stats();
    if (stats.jit !== prior && stats.jitCpus?.length === stats.cpus) {
      return {at: performance.now(), cost: stats.jit.testJitCost ?? null,
        cpus: stats.jitCpus.map(({compiled,compileMs,bytes,failed,refused}) => ({compiled,compileMs,bytes,failed,refused}))};
    }
  } while (performance.now() - start < 3000);
  throw Error('Compiler counters did not refresh');
}
"""
boot.write_text(text.replace(original, replacement) + stats)
