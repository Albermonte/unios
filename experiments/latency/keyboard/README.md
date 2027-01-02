# Physical keyboard HID

Stock iDroid already supports physical keyboard usages. Its panel `IDKY` record carries an arbitrary HID page and usage. The stock host link preserves both. The guest IOKit path creates a real type-3 IOHID keyboard event. Page `0x07` therefore reaches the same guest keyboard service that already handles Home and volume buttons. No UIKit event or text injection is needed.

The local and hosted panels forward trusted key events while the canvas has focus and the panel is connected. Printable keys use the character produced by the computer's layout. The panel sends the corresponding key and modifiers for the guest's default US layout, including Option sequences for common Latin accents. Shortcuts, keypad keys and unmapped keys retain their physical positions.

Browsers with EditContext also send supported characters from committed compositions. Intermediate text, paste and synthetic events are ignored. Focus loss releases held keys. A panel reconnect sends any release that could not be delivered before disconnection. Text handling outside the focused canvas is unchanged.

The canonical module is `experiments/boot-ui/keyboard.mjs`. The latency experiment contains no second copy. Integration changes are limited to the boot import/lifecycle, focusable local and hosted canvases, the local server route, and hosted runtime/source-package mappings.

## Offline verification

```sh
node --test experiments/latency/keyboard/test/keyboard.test.mjs
node experiments/latency/keyboard/test/browser-check.mjs
node experiments/latency/keyboard/test/release-entry.mjs
```

The Node and Chrome checks import the canonical module directly. They cover the exact 20-byte stock packet, physical-code mapping and rejection of synthetic DOM keys. The Chrome check uses Playwright keyboard input. It proves unfocused keys send nothing, explicit physical modifiers remain distinct HID records, focus loss releases keys, reconnect clears a held key, browser text outside the canvas remains intact, and two synthetic events send nothing. All 16 physical browser events were trusted. The release-entry check loads both normal entry documents and the built keyboard asset. [Measured result](chromium-results.json)

## Stock guest verification

[run-settings.mjs](run-settings.mjs) opens the running panel on the checkpoint's original loopback origin. It fingerprints the served HTML, boot script and keyboard module. The runner taps the Settings search field, types with Playwright's physical keyboard API and checks the guest framebuffer for the exact text. Raw screenshots, OCR labels and guest logs stay in the private output directory.

```sh
EXPECTED_ORIGIN="$ORIGIN" EXPECTED_BUILD_ID="$SAVED_BUILD_ID" \
PANEL_URL="$ORIGIN/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2&syncLayers=1" \
PANEL_OCR_DIR="$OCR_DEPENDENCIES" node experiments/latency/keyboard/run-settings.mjs \
  "$CLOSED_PROFILE_COPY" "$REFERENCE_SCREENSHOTS" "$NEW_OUTPUT"
```

Two fresh restores displayed `vpn` after six trusted physical key events each. SpringBoard, backboardd and Preferences retained their PIDs. The second test used the normal release server and loaded every application script directly from it. Earlier attempts recorded a screen-classification timeout and a missing isolation header in the test server. [Firmware results](firmware-result.json)

The source audit records only source revisions, hashes and protocol behavior. No firmware-derived file is in this directory. [Audit](source-audit.json)
