// SPDX-License-Identifier: GPL-3.0-or-later
import { ReimsWebGpuHost } from './reims-webgpu.mjs';

const output = document.querySelector('pre');
try {
  const command = new Uint8Array(await (await fetch('./reims-command.bin')).arrayBuffer());
  const host = await ReimsWebGpuHost.create();
  const context = 1n << 40n;
  host.publishQueue(context + 1n);
  host.publishSurface({ objId: context + 4n, blockOffset: 138412032, width: 64, height: 64, cpuGeneration: 3 });
  await host.publishPipeline({ objId: context + 7n, color: [1, 0, 0, 1] });
  await host.publishPipeline({ objId: context + 8n, color: [0, 1, 0, 1] });
  const frame = await host.submit(command);
  const rgba = new Uint8ClampedArray(frame.pixels.length);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = frame.pixels[i + 2];
    rgba[i + 1] = frame.pixels[i + 1];
    rgba[i + 2] = frame.pixels[i];
    rgba[i + 3] = frame.pixels[i + 3];
  }
  document.querySelector('canvas').getContext('2d', { alpha: false }).putImageData(new ImageData(rgba, frame.width, frame.height), 0, 0);
  output.textContent = JSON.stringify({ commandBytes: command.length, generation: frame.generation, ...host.report() }, null, 2);
} catch (error) {
  output.textContent = error.stack || error.message;
}
