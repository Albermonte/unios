const keyTag = 0x594b4449;
const keyboardPage = 0x07;

const usages = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c,
  Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
  Backslash: 0x31, IntlHash: 0x32, Semicolon: 0x33, Quote: 0x34,
  Backquote: 0x35, Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39,
  PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48, Insert: 0x49, Home: 0x4a,
  PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
  NumLock: 0x53, NumpadDivide: 0x54, NumpadMultiply: 0x55,
  NumpadSubtract: 0x56, NumpadAdd: 0x57, NumpadEnter: 0x58,
  NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65,
  NumpadEqual: 0x67, IntlRo: 0x87, IntlYen: 0x89,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};

for (let i = 0; i < 26; i++) usages['Key' + String.fromCharCode(65 + i)] = 0x04 + i;
for (let i = 1; i <= 9; i++) usages['Digit' + i] = 0x1d + i;
usages.Digit0 = 0x27;
for (let i = 1; i <= 12; i++) usages['F' + i] = 0x39 + i;
for (let i = 1; i <= 9; i++) usages['Numpad' + i] = 0x58 + i;
usages.Numpad0 = 0x62;

export function domCodeToHidUsage(code) {
  return usages[code];
}

export function hidKey(usage, down) {
  const packet = new DataView(new ArrayBuffer(20));
  packet.setUint32(0, keyTag, true);
  packet.setUint32(4, keyboardPage, true);
  packet.setUint32(8, usage, true);
  packet.setUint32(12, Number(down), true);
  return new Uint8Array(packet.buffer);
}

export function installKeyboardInput(canvas, getSender) {
  const view = canvas.ownerDocument.defaultView;
  const held = new Set();
  const pendingReleases = new Set();

  function send(usage, down) {
    const sender = getSender();
    if (!sender) return false;
    sender(hidKey(usage, down));
    return true;
  }

  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onKey(event) {
    if (!event.isTrusted) return;
    const usage = domCodeToHidUsage(event.code);
    if (usage === undefined) return;
    if (event.type === 'keyup') {
      if (!held.delete(usage)) return;
      if (!send(usage, false)) pendingReleases.add(usage);
      consume(event);
      return;
    }
    if (canvas.ownerDocument.activeElement !== canvas || !getSender()) return;
    if (!event.repeat && !held.has(usage)) {
      held.add(usage);
      send(usage, true);
    }
    if (held.has(usage)) consume(event);
  }

  function releaseAll() {
    for (const usage of held) {
      if (!send(usage, false)) pendingReleases.add(usage);
    }
    held.clear();
  }

  function connected() {
    for (const usage of pendingReleases) {
      if (!send(usage, false)) return;
      pendingReleases.delete(usage);
    }
  }

  function disconnected() {
    for (const usage of held) pendingReleases.add(usage);
    held.clear();
  }

  const focus = () => canvas.focus({ preventScroll: true });
  canvas.addEventListener('pointerdown', focus);
  canvas.addEventListener('focusout', releaseAll);
  view.addEventListener('keydown', onKey, true);
  view.addEventListener('keyup', onKey, true);
  view.addEventListener('blur', releaseAll);

  return {
    connected,
    disconnected,
    destroy() {
      releaseAll();
      canvas.removeEventListener('pointerdown', focus);
      canvas.removeEventListener('focusout', releaseAll);
      view.removeEventListener('keydown', onKey, true);
      view.removeEventListener('keyup', onKey, true);
      view.removeEventListener('blur', releaseAll);
    },
  };
}
