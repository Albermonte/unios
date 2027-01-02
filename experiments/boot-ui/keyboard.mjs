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

const characters = new Map([[' ', { usage: usages.Space }]]);
function row(first, plain, shifted) {
  for (let i = 0; i < plain.length; i++) {
    characters.set(plain[i], { usage: usages[first] + i, shift: false });
    characters.set(shifted[i], { usage: usages[first] + i, shift: true });
  }
}
row('KeyA', 'abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');
row('Digit1', '1234567890', '!@#$%^&*()');
row('Minus', '-=[]\\', '_+{}|');
row('Semicolon', ";'`,./", ':"~<>?');

// The guest's US keyboard uses Option plus a dead key, then the letter.
for (const [prefix, letters] of [['KeyE', 'áéíóú'], ['KeyU', 'äëïöüÿ'], ['KeyN', 'ãñõ'],
  ['KeyI', 'âêîôû'], ['Backquote', 'àèìòù']]) {
  for (const letter of letters + letters.toUpperCase()) {
    characters.set(letter, { ...characters.get(letter.normalize('NFD')[0]), prefix: usages[prefix] });
  }
}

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
  const held = new Map();
  const tapped = new Set();
  const pendingReleases = new Set();
  let altGraph = false;

  function send(usage, down) {
    const sender = getSender();
    if (!sender) return false;
    sender(hidKey(usage, down));
    return true;
  }

  function release(code) {
    const usage = held.get(code);
    if (!held.delete(code)) return false;
    if (!send(usage, false)) pendingReleases.add(usage);
    return true;
  }

  function consume(event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // A translated key and a physical shortcut can share a guest key.
  // End the previous press so its keyup cannot release the new one.
  function releasePrevious(usage, prefix) {
    for (const [code, value] of held) {
      if (value === usage || value === prefix) {
        send(value, false);
        held.delete(code);
      }
    }
  }

  // Only alter modifiers for the translated keystroke. A held Shift or
  // AltGraph still belongs to the physical key that will release it.
  function typeKey({ usage, shift, prefix }, code) {
    const restore = [];
    releasePrevious(usage, prefix);
    for (const value of held.values()) {
      if (value === usages.ShiftLeft || value === usages.ShiftRight) {
        if (shift === false || prefix) restore.push(value);
      } else if (value === usages.AltRight || value === usages.ControlLeft) {
        restore.push(value);
      }
    }
    const addShift = shift && (prefix || !(held.has('ShiftLeft') || held.has('ShiftRight')));
    for (const value of restore) send(value, false);
    if (prefix) {
      send(usages.AltLeft, true);
      send(prefix, true);
      send(prefix, false);
      send(usages.AltLeft, false);
    }
    if (addShift) send(usages.ShiftLeft, true);
    send(usage, true);
    // A guest repeat after restoring modifiers would type a different character.
    // Finish these strokes now and use browser repeats to replay the translation.
    if (!code || prefix || addShift || restore.length) {
      send(usage, false);
      if (code) tapped.add(code);
    } else {
      held.set(code, usage);
    }
    if (addShift) send(usages.ShiftLeft, false);
    for (const value of restore) send(value, true);
  }

  // Page controls take the keys away from the guest. A modifier still held when
  // the person comes back sends no keydown of its own, and may be on either side.
  function syncModifiers(event) {
    if (event.getModifierState('AltGraph')) return;
    for (const [name, active] of [['Shift', event.shiftKey], ['Control', event.ctrlKey],
      ['Alt', event.altKey], ['Meta', event.metaKey]]) {
      const sides = [name + 'Left', name + 'Right'].filter(side => side !== event.code);
      if (!active) sides.forEach(release);
      else if (event.type === 'keydown' && !event.key.startsWith(name) && !sides.some(side => held.has(side))) {
        if (send(usages[sides[0]], true)) held.set(sides[0], usages[sides[0]]);
      }
    }
  }

  function onKey(event) {
    if (!event.isTrusted) return;
    const { code } = event;
    if (event.type === 'keyup') {
      syncModifiers(event);
      if (tapped.delete(code) || release(code)) consume(event);
      return;
    }
    if (canvas.ownerDocument.activeElement !== canvas || !getSender()) return;
    if (event.key === 'Dead' || event.key === 'Process' || event.isComposing) return;
    syncModifiers(event);
    if (!held.has(code) && (!event.repeat || tapped.has(code))) {
      const usage = domCodeToHidUsage(code);
      if (usage === undefined) return;
      if (code === 'AltRight') altGraph = event.key === 'AltGraph';
      const shortcut = event.metaKey || ((event.ctrlKey || event.altKey) && !(altGraph && held.has('AltRight')));
      const key = !shortcut && !code.startsWith('Numpad') && characters.get(event.key);
      tapped.delete(code);
      if (key) typeKey(key, code);
      else {
        releasePrevious(usage);
        send(usage, true);
        held.set(code, usage);
      }
    }
    if (held.has(code) || tapped.has(code)) consume(event);
  }

  function releaseAll() {
    for (const code of [...held.keys()]) release(code);
    tapped.clear();
  }

  function connected() {
    for (const usage of pendingReleases) {
      if (!send(usage, false)) return;
      pendingReleases.delete(usage);
    }
  }

  function disconnected() {
    for (const usage of held.values()) pendingReleases.add(usage);
    held.clear();
    tapped.clear();
  }

  // A canvas needs an EditContext to receive IME commits in Chromium.
  // Leave ordinary typing to onKey and keep browser paste out of the context.
  function beforeInput(event) {
    if (!event.isComposing) event.preventDefault();
  }

  const edit = view.EditContext && new view.EditContext();
  if (edit) {
    canvas.editContext = edit;
    canvas.addEventListener('beforeinput', beforeInput);
    edit.oncompositionend = event => {
      edit.updateText(0, edit.text.length, '');
      edit.updateSelection(0, 0);
      if (!event.isTrusted || canvas.ownerDocument.activeElement !== canvas || !getSender()) return;
      for (const letter of event.data.normalize('NFC')) {
        const key = characters.get(letter);
        if (!key) continue;
        typeKey(key);
      }
    };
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
      if (edit) {
        canvas.removeEventListener('beforeinput', beforeInput);
        edit.oncompositionend = null;
        canvas.editContext = null;
      }
      canvas.removeEventListener('pointerdown', focus);
      canvas.removeEventListener('focusout', releaseAll);
      view.removeEventListener('keydown', onKey, true);
      view.removeEventListener('keyup', onKey, true);
      view.removeEventListener('blur', releaseAll);
    },
  };
}
