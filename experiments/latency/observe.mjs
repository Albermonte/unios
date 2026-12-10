// Runs inside the panel page. All timestamps share the page's monotonic clock.
export async function observePanel(reference) {
  const width = 240, height = 520;
  const target = new OffscreenCanvas(width, height);
  const context = target.getContext('2d', { willReadFrequently: true });
  function sample(image) {
    context.drawImage(image, 0, 0, width, height);
    return context.getImageData(0, 0, width, height).data;
  }

  const references = {};
  for (const [name, png] of Object.entries(reference)) {
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    references[name] = sample(image);
  }

  function matchInk(pixels, template, [left, top, right, bottom]) {
    let both = 0, total = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const i = 4 * (y * width + x);
        const a = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 148;
        const b = Math.max(template[i], template[i + 1], template[i + 2]) < 148;
        both += a && b;
        total += Number(a) + Number(b);
      }
    }
    return 2 * both / Math.max(1, total);
  }

  function isHome(pixels, template) {
    let error = 0, count = 0;
    for (let y = 168; y < 389; y += 3) {
      for (let x = 8; x < 230; x += 3) {
        const i = 4 * (y * width + x);
        for (let c = 0; c < 3; c++) error += Math.abs(pixels[i + c] - template[i + c]);
        count += 3;
      }
    }
    let both = 0, total = 0;
    for (let y = 425; y < 441; y++) for (let x = 100; x < 140; x++) {
      const i = 4 * (y * width + x);
      const a = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) > 65;
      const b = Math.min(template[i], template[i + 1], template[i + 2]) > 65;
      both += a && b;
      total += Number(a) + Number(b);
    }
    return error < 22 * count && 2 * both > .65 * total;
  }

  const probe = window.latencyProbe = { frames: [], input: [], last: null, recording: false };
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      if (probe.recording && event.target instanceof HTMLCanvasElement) {
        probe.input.push({ type, trusted: event.isTrusted, device: event.pointerType, at: performance.now() });
      }
    }, true);
  }
  const submit = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (...args) {
    const result = submit.apply(this, args);
    if (this.canvas !== document.querySelector('canvas') || this.canvas.width < 390) return result;
    const at = performance.now();
    const pixels = sample(this.canvas);
    const title = matchInk(pixels, references.settings, [7, 62, 108, 90]);
    const rows = matchInk(pixels, references.settings, [44, 188, 135, 304]);
    const general = matchInk(pixels, references.general, [42, 239, 151, 341]);
    const screen = title > .68 && rows > .57 ? 'settings' : general > .72 ? 'general' :
      references.home && isHome(pixels, references.home) ? 'home' : 'other';
    probe.last = { at, screen, title, rows, general, sampledMs: performance.now() - at };
    if (probe.recording) probe.frames.push(probe.last);
    return result;
  };
}
