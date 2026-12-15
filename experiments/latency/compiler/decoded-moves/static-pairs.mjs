import { execFileSync } from 'node:child_process';

const isReg = (s) => /^[xw]([0-9]+|zr)$/.test(s);
const isSp = (s) => /^w?sp$/.test(s);
const imm = (s) => s?.startsWith('#');

function kind(mnemonic, text) {
  const r = text.split(',').map((s) => s.trim());
  switch (mnemonic) {
    case 'adrp': case 'adr': case 'movz': case 'movn': return 'movi';
    case 'movk': return 'movk';
    case 'mov':
      if (imm(r[1])) return 'movi';
      if (isSp(r[0]) || isSp(r[1])) return 'add_i';
      return isReg(r[0]) && isReg(r[1]) ? 'mov' : 'other';
    case 'add': case 'sub':
      if (imm(r[2])) return 'add_i';
      if (r.length === 3 && isReg(r[2]) && !isSp(r[0]) && !isSp(r[1])) return 'add_rr';
      return 'addsub_r';
    case 'orr': case 'and': case 'eor': return imm(r[2]) ? 'logic_i' : 'logic_r';
    case 'ldr': case 'ldrb': case 'ldrh': case 'ldrsw': case 'ldur': case 'ldp': return 'load';
    case 'str': case 'strb': case 'strh': case 'stur': case 'stp': return 'store';
    case 'cmp': case 'cmn': case 'subs': case 'adds': case 'tst': case 'ands': return 'flags';
    case 'b': case 'bl': case 'br': case 'blr': case 'ret': case 'braa': case 'blraa': case 'retab':
    case 'retaa': case 'braaz': case 'blraaz': case 'brk': case 'svc': return 'end';
    default:
      if (/^(b\.|cbn?z|tbn?z)/.test(mnemonic)) return 'branch';
      return 'other';
  }
}

const members = new Set(['movi', 'mov', 'add_i']);
const singles = new Map();
const pairs = new Map();
let total = 0;
let paired = 0;
for (const file of process.argv.slice(2)) {
  const args = ['-d', '--no-show-raw-insn', '--no-leading-addr'];
  if (process.env.ARCH) args.push(`--arch=${process.env.ARCH}`);
  const out = execFileSync('llvm-objdump', [...args, file], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  let prev = null;
  let open = false;
  for (const line of out.split('\n')) {
    const m = line.match(/^\s+([a-z0-9.]+)\s*(.*)$/);
    if (!m) {
      prev = null;
      open = false;
      continue;
    }
    const k = kind(m[1], m[2].split(/\s*\/\//)[0]);
    total++;
    singles.set(k, (singles.get(k) ?? 0) + 1);
    if (prev && prev !== 'end' && prev !== 'branch') pairs.set(`${prev}+${k}`, (pairs.get(`${prev}+${k}`) ?? 0) + 1);
    if (open && members.has(k)) {
      paired++;
      open = false;
    } else open = members.has(k);
    prev = k;
  }
}
const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ k, n: v, share: +(v / total).toFixed(4) }));
console.log(JSON.stringify({ files: process.argv.length - 2, instructions: total, pairedDispatchesSaved: paired, kinds: top(singles, 20), pairs: top(pairs, 30) }, null, 1));
