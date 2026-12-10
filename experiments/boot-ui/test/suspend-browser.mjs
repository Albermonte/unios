import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const [sdk, kernel, initrd, disk] = process.argv.slice(2);
if (!disk) throw new Error('Usage: node suspend-browser.mjs SDK_DIR KERNEL_WASM BASE_CPIO TEST_EXT4');
const assets = new Map([
  ['/suspend.mjs', fileURLToPath(new URL('../suspend.mjs', import.meta.url))],
  ['/kernel.wasm', kernel], ['/base.cpio', initrd], ['/test.ext4', disk],
]);
const server = createServer(async (req, res) => {
  try {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<!doctype html><title>UniOS suspend probe</title>');
    }
    const path = assets.get(req.url) || (/^\/sdk\/(?:_chunks\/)?[\w-]+\.mjs$/.test(req.url) && join(sdk, req.url.slice(5)));
    if (!path) return res.writeHead(404).end();
    const { size } = await stat(path);
    res.setHeader('Content-Type', path.endsWith('.mjs') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
    let start = 0, end = size - 1;
    if (req.url === '/test.ext4') {
      res.setHeader('ETag', '"suspend-browser-test"');
      res.setHeader('Accept-Ranges', 'bytes');
      if (req.headers.range) {
        const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range);
        if (!range) return res.writeHead(416).end();
        start = Number(range[1]);
        end = Math.min(end, Number(range[2]));
        if (start > end) return res.writeHead(416).end();
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      }
    }
    res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD') return res.end();
    await pipeline(createReadStream(path, { start, end }), res);
  } catch (error) {
    if (!res.headersSent && !res.destroyed) res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    else res.destroy();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage();
  const timeout = setTimeout(() => page.close(), 120_000);
  try {
    await page.addInitScript(() => {
      window.suspendProbe = async () => {
        const { createKernel, encodeSnapshot, decodeSnapshot } = await import('/sdk/web.mjs');
        const { openSuspendStore } = await import('/suspend.mjs');
        const identity = { diskName: 'suspend-probe', pin: 'suspend-probe-build', encodeSnapshot, decodeSnapshot };
        const options = {
          worker: true, cpus: 2, memoryMiB: 384, memoryFallbackMiB: [], jit: true,
          kernel: `${location.origin}/kernel.wasm`, initrd: `${location.origin}/base.cpio`,
          cmdline: 'console=hvc0 rdinit=/init kw.user=root selinux_permissive',
          disks: [{ kind: 'http', url: `${location.origin}/test.ext4`, persist: 'suspend-probe', prefetch: false }],
        };
        function terminal(pty) {
          const reader = pty.output.getReader();
          const decoder = new TextDecoder();
          let text = '';
          return async () => {
            await pty.write('next\r');
            for (;;) {
              const { done, value } = await reader.read();
              if (done) throw new Error('Shell ended before replying');
              text += decoder.decode(value, { stream: true });
              const match = /count=(\d+)\r?\n/.exec(text);
              if (match) {
                text = text.slice(match.index + match[0].length);
                return Number(match[1]);
              }
            }
          };
        }
        return { createKernel, openSuspendStore, identity, options, terminal };
      };
    });
    const boot = await page.goto(url);
    assert.equal(boot.status(), 200);
    const before = await page.evaluate(async () => {
      const { createKernel, openSuspendStore, identity, options, terminal } = await window.suspendProbe();
      const store = await openSuspendStore(identity);
      const start = performance.now();
      const vm = await createKernel(options);
      const mounted = await vm.exec('/bin/sh', ['-ec', 'mkdir /disk; disk=$(awk \'$4 ~ /^(wd|vd)[a-z]$/ {print "/dev/"$4; exit}\' /proc/partitions); mount "$disk" /disk; echo retained >/disk/resume-test']);
      if (mounted.exitCode !== 0) throw new Error(JSON.stringify(mounted));
      const shell = await vm.spawn('/bin/sh', ['-c', 'n=0; while read -r line; do n=$((n+1)); printf "count=%d\\n" "$n"; done'], { detachable: true });
      shell.ended.catch(() => {});
      if (!shell.sessionId) throw new Error('Base initramfs kwtty did not negotiate detachable PTYs');
      const enumerate = terminal(shell);
      const first = await enumerate();
      const bootMs = performance.now() - start;
      const state = { sessionId: shell.sessionId, root: '/disk' };
      const original = FileSystemFileHandle.prototype.createWritable;
      let failed;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const writer = await original.apply(this, args);
        if (this.name.startsWith('unios-suspend-')) {
          const write = writer.write.bind(writer);
          writer.write = async (data) => {
            await write(data);
            throw new DOMException('injected suspend write failure', 'QuotaExceededError');
          };
        }
        return writer;
      };
      try {
        await store.save(vm, state);
      } catch (error) {
        failed = error.message;
      } finally {
        FileSystemFileHandle.prototype.createWritable = original;
      }
      if (!failed?.includes('injected suspend write failure')) throw new Error(`Wrong save failure: ${failed}`);
      const afterFailure = await enumerate();
      const emptyAfterFailure = await store.inspect();
      const cancellation = new AbortController();
      let aborted;
      FileSystemFileHandle.prototype.createWritable = async function (...args) {
        const writer = await original.apply(this, args);
        if (this.name.startsWith('unios-suspend-')) {
          const close = writer.close.bind(writer);
          writer.close = async () => {
            await close();
            cancellation.abort(new Error('injected abort at publication'));
          };
        }
        return writer;
      };
      try {
        await store.save(vm, state, { signal: cancellation.signal });
      } catch (error) {
        aborted = error.message;
      } finally {
        FileSystemFileHandle.prototype.createWritable = original;
      }
      if (!aborted?.includes('injected abort at publication')) throw new Error(`Wrong abort failure: ${aborted}`);
      const afterAbort = await enumerate();
      const emptyAfterAbort = await store.inspect();
      const saving = performance.now();
      await store.save(vm, state);
      const saveMs = performance.now() - saving;
      const saved = await store.inspect();
      const wrongStore = await openSuspendStore({ ...identity, pin: 'another-build' });
      const incompatible = await wrongStore.inspect();
      let wrongPin;
      try {
        await wrongStore.load();
      } catch (error) {
        wrongPin = error.message;
      }
      if (!wrongPin?.includes('different disk or build')) throw new Error(`Wrong pin accepted: ${wrongPin}`);
      return { pid: shell.pid, state, first, afterFailure, emptyAfterFailure, afterAbort, emptyAfterAbort, saved, incompatible, bootMs, saveMs };
    });
    assert.equal(before.first, 1);
    assert.equal(before.afterFailure, 2);
    assert.equal(before.emptyAfterFailure, 'empty');
    assert.equal(before.afterAbort, 3);
    assert.equal(before.emptyAfterAbort, 'empty');
    assert.equal(before.saved, 'ready');
    assert.equal(before.incompatible, 'incompatible');

    await page.reload();
    const restored = await page.evaluate(async () => {
      const { createKernel, openSuspendStore, identity, options, terminal } = await window.suspendProbe();
      const store = await openSuspendStore(identity);
      const start = performance.now();
      const { snapshot, state } = await store.load();
      const readyAfterLoad = await store.inspect();
      const vm = await createKernel({ ...options, restore: snapshot, transferRestore: true });
      try {
        const shell = await vm.attach(state.sessionId, { replay: false });
        shell.ended.catch(() => {});
        const count = await terminal(shell)();
        const marker = await vm.exec('/bin/cat', [`${state.root}/resume-test`]);
        const readyBeforeDiscard = await store.inspect();
        await store.discard();
        return { pid: shell.pid, state, count, marker, readyAfterLoad, readyBeforeDiscard,
          spent: await store.inspect(), retryAfterDiscard: await store.load(), resumeMs: performance.now() - start };
      } finally {
        await vm.stop();
      }
    });
    assert.equal(restored.pid, before.pid);
    assert.deepEqual(restored.state, before.state);
    assert.equal(restored.count, 4);
    assert.equal(restored.marker.exitCode, 0);
    assert.equal(restored.marker.stdout.trim(), 'retained');
    assert.equal(restored.readyAfterLoad, 'ready');
    assert.equal(restored.readyBeforeDiscard, 'ready');
    assert.equal(restored.spent, 'empty');
    assert.equal(restored.retryAfterDiscard, null);
    console.log(JSON.stringify({ browser: browser.version(), memoryMiB: 384, missedWriteRecovered: true, ...before, ...restored }));
  } finally {
    clearTimeout(timeout);
    await page.close();
  }
} finally {
  await browser?.close();
  server.close();
}
