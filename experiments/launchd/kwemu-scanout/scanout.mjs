const fileTag = 0x464d4449, frameTag = 0x534d4449, ackTag = 0x414d4449, powerTag = 0x57504449;
const bgraTag = 0x424d4449;

export async function readSharedPanel(vm, stream, writer, onPower, onFrame) {
  const header = new Uint8Array(16);
  const fields = new DataView(header.buffer);
  const ack = new DataView(new ArrayBuffer(20));
  ack.setUint32(0, ackTag, true);
  let file, used = 0, image, rgba, pixels;
  try {
    for await (const chunk of stream) {
      for (let offset = 0; offset < chunk.length;) {
        const n = Math.min(chunk.length - offset, header.length - used);
        header.set(chunk.subarray(offset, offset + n), used);
        offset += n;
        used += n;
        if (used < header.length) continue;
        used = 0;
        const tag = fields.getUint32(0, true);
        if (tag === fileTag && !file) {
          const suffix = String.fromCharCode(...header.subarray(4, 10));
          if (!/^[a-zA-Z0-9]{6}$/.test(suffix)) throw new Error('Invalid shared panel file');
          file = await vm.shm.open('unios-panel-' + suffix, { timeout: 5000 });
          if (file.size !== fields.getUint32(12, true) || !file.inPlace) throw new Error('Shared panel pages unavailable');
          continue;
        }
        if (tag === powerTag) {
          onPower(Boolean(fields.getUint32(4, true)), fields.getUint32(8, true));
          continue;
        }
        const width = fields.getUint32(4, true), height = fields.getUint32(8, true);
        if ((tag !== frameTag && tag !== bgraTag) || !file || !width || !height || width * height * 4 > file.size) {
          throw new Error('Invalid shared panel frame');
        }
        if (image?.width !== width || image.height !== height) {
          image = new ImageData(width, height);
          rgba = new Uint8Array(image.data.buffer);
          pixels = new Uint32Array(rgba.buffer);
        }
        const sequence = fields.getUint32(12, true);
        let changed = true;
        if (tag === bgraTag) {
          // Shared runs start on page boundaries and stay stable until the ACK.
          let written = 0, difference = 0;
          for (const run of file.views(0, rgba.length)) {
            if ((run.byteOffset | run.byteLength) & 3) throw new Error('Unaligned shared panel run');
            const source = new Uint32Array(run.buffer, run.byteOffset, run.byteLength / 4);
            for (let i = 0; i < source.length; i++) {
              const bgr = source[i];
              const rgb = 0xff000000 | ((bgr & 0xff) << 16) | (bgr & 0xff00) | ((bgr >>> 16) & 0xff);
              difference |= rgb ^ pixels[written];
              pixels[written++] = rgb;
            }
          }
          if (written !== pixels.length) throw new Error('Incomplete shared panel frame');
          changed = difference !== 0;
        } else {
          file.readSync(0, rgba.length, rgba);
        }
        ack.setUint32(4, sequence, true);
        await writer.write(new Uint8Array(ack.buffer));
        if (changed) onFrame(image, sequence);
      }
    }
    throw new Error(used ? 'Truncated shared panel header' : 'Shared panel disconnected');
  } finally {
    await file?.close();
  }
}
