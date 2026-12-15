// Runs inside the panel page. All timestamps share the page's monotonic clock.
export async function observePanel(reference) {
  // A sleeping host can pause Chromium's monotonic clock between two frames.
  const wallOrigin = Date.now() - performance.now();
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

  const probe = window.latencyProbe = { frames: [], input: [], last: null, firstSeen: {}, recording: false };
  probe.clockDriftMs = () => Math.round(Date.now() - performance.now() - wallOrigin);
  let latestPixels, touchPixels;
  function different(a, b) {
    if (!a) return false;
    // Exclude the status bar and home indicator. Ignore subpixel raster noise.
    let changes = 0;
    for (let y = 31; y < height - 19; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const i = 4 * (y * width + x);
        const delta = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
        if (delta >= 36 && ++changes >= 16) return true;
      }
    }
    return false;
  }
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      if (probe.recording && event.target instanceof HTMLCanvasElement) {
        if (type === 'pointerdown') touchPixels = latestPixels;
        const rect = event.target.getBoundingClientRect();
        probe.input.push({ type, trusted: event.isTrusted, device: event.pointerType, at: performance.now(),
          x: (event.clientX - rect.x) / rect.width, y: (event.clientY - rect.y) / rect.height });
      }
    }, true);
  }
  function observeFrame(canvas) {
    if (canvas !== document.querySelector('canvas') || canvas.width < 390) return;
    const at = performance.now();
    const pixels = sample(canvas);
    const title = matchInk(pixels, references.settings, [7, 62, 108, 90]);
    const rows = matchInk(pixels, references.settings, [44, 188, 135, 304]);
    const general = matchInk(pixels, references.general, [42, 239, 151, 341]);
    const screen = title > .68 && rows > .57 ? 'settings' : general > .72 ? 'general' :
      references.home && isHome(pixels, references.home) ? 'home' :
      references.safari && matchInk(pixels, references.safari, [50, 72, 196, 99]) > .77 &&
        matchInk(pixels, references.safari, [8, 262, 228, 438]) > .79 ? 'safari' : 'other';
    probe.firstSeen[screen] ??= at;
    const contentChanged = probe.recording && touchPixels ? different(touchPixels, pixels) : undefined;
    const changedSincePrevious = probe.measureMotion ? different(latestPixels, pixels) : undefined;
    latestPixels = pixels;
    probe.last = { at, screen, title, rows, general, contentChanged, changedSincePrevious, sampledMs: performance.now() - at };
    if (probe.recording) probe.frames.push(probe.last);
  }
  for (const method of ['putImageData', 'drawImage']) {
    const submit = CanvasRenderingContext2D.prototype[method];
    CanvasRenderingContext2D.prototype[method] = function (...args) {
      const result = submit.apply(this, args);
      observeFrame(this.canvas);
      return result;
    };
  }
}
