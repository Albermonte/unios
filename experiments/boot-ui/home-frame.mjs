export function sampleFrame(scale) {
  const source = document.querySelector('canvas');
  const status = document.querySelector('#status')?.textContent;
  if (!source || !status) throw new Error('Missing iOS boot panel');
  if (source.dataset.power === 'off' || !/^Panel connected · .* · Frame \d+$/.test(status) ||
      source.width !== 390 * scale || source.height !== 844 * scale) {
    return { status, home: false };
  }

  // Sample the iPhone14,7 Home layout at a fixed size, independent of panel scale.
  const width = 240, height = 520;
  const context = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const offset = (x, y) => 4 * (y * width + x);
  function contrast(x1, y1, x2, y2) {
    const a = offset(x1, y1), b = offset(x2, y2);
    return Math.max(Math.abs(data[a] - data[b]), Math.abs(data[a + 1] - data[b + 1]),
      Math.abs(data[a + 2] - data[b + 2]));
  }
  function icon(x, y) {
    let edges = 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let votes = 0;
      for (let t = -10; t <= 10; t++) {
        const px = x + dy * t, py = y + dx * t;
        if (contrast(px + dx * 17, py + dy * 17, px + dx * 22, py + dy * 22) > 30) votes++;
      }
      if (votes >= 12) edges++;
    }
    // Check interior detail so solid icon placeholders cannot fill out a row.
    if (edges < 3) return false;
    let detail = 0;
    for (let j = y - 12; j <= y + 12; j += 2) {
      for (let i = x - 12; i <= x + 10; i += 2) {
        if (contrast(i, j, i + 2, j) > 22) detail++;
      }
    }
    return detail >= 10;
  }
  function light(x, y) {
    const i = offset(x, y);
    return Math.min(data[i], data[i + 1], data[i + 2]);
  }
  let search = 0;
  for (let y = 427; y < 439; y++) {
    for (let x = 100; x < 140; x++) {
      if (light(x, y) > Math.max(light(x, y - 5), light(x, y + 5)) + 27) search++;
    }
  }
  const countIcons = y => [37, 93, 148, 203].filter(x => icon(x, y)).length;
  const rows = [182, 242, 302, 362].map(countIcons);
  const dock = countIcons(483);
  return { status, home: rows.filter(count => count >= 2).length >= 3 && dock >= 3 && search >= 15,
    rows, dock, search };
}
