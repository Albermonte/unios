import assert from 'node:assert/strict';
import test from 'node:test';

const keyboard = await import('../../../boot-ui/keyboard.mjs').catch(() => ({}));

test('encodes the stock iDroid IDKY keyboard packet', () => {
  assert.equal(typeof keyboard.hidKey, 'function', 'hidKey is not implemented');
  const packet = keyboard.hidKey(0x04, true);
  assert.deepEqual([...packet], [
    0x49, 0x44, 0x4b, 0x59,
    0x07, 0x00, 0x00, 0x00,
    0x04, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  assert.deepEqual([...keyboard.hidKey(0xe1, false).slice(8, 16)], [
    0xe1, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
});

test('maps physical DOM codes to USB HID keyboard usages', () => {
  assert.equal(typeof keyboard.domCodeToHidUsage, 'function', 'domCodeToHidUsage is not implemented');
  const expected = {
    KeyA: 0x04, KeyZ: 0x1d,
    Digit1: 0x1e, Digit0: 0x27,
    Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c,
    Minus: 0x2d, Equal: 0x2e, BracketLeft: 0x2f, BracketRight: 0x30,
    Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35,
    Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39,
    F1: 0x3a, F12: 0x45, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48,
    Insert: 0x49, Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d,
    PageDown: 0x4e, ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52,
    NumLock: 0x53, NumpadDivide: 0x54, NumpadMultiply: 0x55, NumpadSubtract: 0x56,
    NumpadAdd: 0x57, NumpadEnter: 0x58, Numpad1: 0x59, Numpad0: 0x62,
    NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65, NumpadEqual: 0x67,
    ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3,
    ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
  };
  for (const [code, usage] of Object.entries(expected)) {
    assert.equal(keyboard.domCodeToHidUsage(code), usage, code);
  }
  assert.equal(keyboard.domCodeToHidUsage('Unidentified'), undefined);
});

class FakeCanvas extends EventTarget {
  constructor() {
    super();
    this.ownerDocument = { activeElement: null, defaultView: new EventTarget() };
  }

  focus() {
    this.ownerDocument.activeElement = this;
  }
}

function keyEvent(type, code) {
  const event = new Event(type, { cancelable: true });
  Object.defineProperties(event, {
    code: { value: code },
    repeat: { value: false },
  });
  return event;
}

test('rejects synthetic DOM keyboard events', () => {
  assert.equal(typeof keyboard.installKeyboardInput, 'function', 'installKeyboardInput is not implemented');
  const canvas = new FakeCanvas();
  const packets = [];
  const bridge = keyboard.installKeyboardInput(canvas, () => packet => packets.push(packet));
  const view = canvas.ownerDocument.defaultView;

  canvas.dispatchEvent(new Event('pointerdown'));
  const down = keyEvent('keydown', 'KeyA');
  view.dispatchEvent(down);
  view.dispatchEvent(keyEvent('keyup', 'KeyA'));
  assert.deepEqual(packets, []);
  assert.equal(down.defaultPrevented, false);

  bridge.destroy();
});
