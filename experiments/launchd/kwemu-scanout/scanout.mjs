const fileTag = 0x464d4449, frameTag = 0x534d4449, ackTag = 0x414d4449, powerTag = 0x57504449;

export async function readSharedPanel(vm, stream, writer, onPower, onFrame) {
  const header = new Uint8Array(16);
  const fields = new DataView(header.buffer);
  const ack = new DataView(new ArrayBuffer(20));
  ack.setUint32(0, ackTag, true);
  let file, used = 0, image, rgba;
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
        if (tag !== frameTag || !file || !width || !height || width * height * 4 > file.size) {
          throw new Error('Invalid shared panel frame');
        }
        if (image?.width !== width || image.height !== height) {
          image = new ImageData(width, height);
          rgba = new Uint8Array(image.data.buffer);
        }
        const sequence = fields.getUint32(12, true);
        file.readSync(0, rgba.length, rgba);
        ack.setUint32(4, sequence, true);
        await writer.write(new Uint8Array(ack.buffer));
        onFrame(image, sequence);
      }
    }
    throw new Error(used ? 'Truncated shared panel header' : 'Shared panel disconnected');
  } finally {
    await file?.close();
  }
}
