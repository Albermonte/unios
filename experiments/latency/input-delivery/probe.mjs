// SPDX-License-Identifier: GPL-3.0-or-later
export async function begin() {
  const { calibrateTapTrace } = await import('/boot.mjs');
  const controller = new AbortController();
  const pointers = [];
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, event => {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      const canvas = event.target;
      const box = canvas.getBoundingClientRect();
      pointers.push({ type, trusted: event.isTrusted, id: event.pointerId, device: event.pointerType,
        x: event.clientX, y: event.clientY, left: box.left, top: box.top, width: box.width, height: box.height,
        pixelX: (event.clientX - box.left) * canvas.width / box.width,
        pixelY: (event.clientY - box.top) * canvas.height / box.height });
    }, { capture: true, signal: controller.signal });
  }
  window.deliveryCapture = { controller, pointers };
  try {
    return await calibrateTapTrace(true);
  } catch (error) {
    return { error: error.message };
  }
}

export async function finish(start) {
  const { controller, pointers } = window.deliveryCapture;
  controller.abort();
  const { calibrateTapTrace, readTapTrace } = await import('/boot.mjs');
  let stop;
  try {
    stop = await calibrateTapTrace(false);
  } catch (error) {
    stop = { error: error.message };
  }
  try {
    const rows = await readTapTrace();
    const records = start.index ? rows.filter(row => row.n >= start.index - 1 && (!stop.index || row.n <= stop.index)) : [];
    return { start, stop, pointers, records };
  } catch (error) {
    return { start, stop, pointers, records: [], error: error.message };
  }
}
