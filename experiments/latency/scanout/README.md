# Shared BGRA on the current iOS runtime

The release converts pixels to RGBA and hashes them while holding the guest scanout lock. The [BGRA experiment](bgra.patch) copies visible rows under that lock. The [browser reader](../../launchd/kwemu-scanout/scanout.mjs) converts each shared page run directly into ImageData, compares the full opaque image and acknowledges the sequence. It keeps no shared views across an await. This removes a 5,266,560-byte staging copy at 780 × 1688. The guest still copies the composited framebuffer into shared storage. Both paths use the same frame limit.

## Reproduce

From the repository root, use a fresh private directory and the release hosted build.

```sh
lab=$(mktemp -d)
sh experiments/latency/startup/build-lock.sh "$lab/bgra" bgra
node --test experiments/launchd/kwemu-scanout/scanout.test.mjs
node experiments/latency/serve-hosted.mjs "$lab/bgra/site" .build/disk .build/hosted-assets.json 18732
```

Serve the unmodified .build/site on port 18731. Use separate empty profiles on each origin. Keep the saved profiles closed and copy each to a fresh directory before every restore. Set PROOF to the private reference directory and PANEL_OCR_DIR to the local Tesseract installation.

```sh
export PANEL_URL="http://127.0.0.1:$PORT/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&panelScale=2&syncLayers=1"
export LAUNCH_RATE=1 DISCARD_FIRMWARE_DOWNLOADS=1
mkdir "$lab/profile-$PORT"
START_SCREEN=home WARM_ACTIONS=8 SAVE_VM=1 node experiments/latency/replay.mjs "$lab/profile-$PORT" "$PROOF" "$lab/cold-$PORT" 1
node experiments/latency/scanout/verify-destinations.mjs "$lab/cold-$PORT" 2 10
node experiments/latency/summarize.mjs "$lab/cold-$PORT" "$PORT" 8
cp -cR "$lab/profile-$PORT" "$lab/restore-$PORT-$RUN"
START_SCREEN=general WARM_ACTIONS=0 REPLAY_WORKLOAD=scroll node experiments/latency/replay.mjs "$lab/restore-$PORT-$RUN" "$PROOF" "$lab/scroll-$PORT-$RUN" 1
node experiments/latency/scanout/scroll-results.mjs "$lab"/scroll-*
```

The [panel fixture](../../launchd/kwemu-scanout/README.md) uses the patched hostlink.cpp from the private build. [Chromium checks](../../../evidence/interactive/scanout/panel.ndjson) compared every pixel with the expected image, withheld one acknowledgement during updates and checked cleanup. The BGRA path made zero SDK copy reads.

## Results on Chrome 158, M2 Pro, six vCPUs and a 1× clock

All [release](../../../evidence/interactive/scanout/scale-two-dec12-ocr.json) and [BGRA](../../../evidence/interactive/scanout/bgra-two-dec12-ocr.json) screenshots matched the expected title and 780 × 1688 resolution. In [one cold pair](../../../evidence/interactive/scanout/paired.json), BGRA reached Home in 98.39 s versus 96.66 s. Eight warm actions per boot all worked. BGRA won three pairs and its median completion time rose from 2,608 to 2,963 ms.

[Six independent Chrome restores](../../../evidence/interactive/scanout/scroll.json) used copies of those two General checkpoints. Run order was BA, AB, BA with B for BGRA. Scrolling moved the expected labels in every run. BGRA delivered 9.80, 8.91 and 9.19 changed frames per second. The release delivered 8.70, 8.21 and 9.92. All six restored General in 2.21–3.10 s. The control's best run beat every treatment. Keep the release transport. Neither arm approached 30 FPS.
