# Nimiq Pay acceptance workload

Use an authorized iPhoneOS archive of Nimiq Pay 2.25.0 build 121 (`com.nimiq.pay`). Verify the existing signature with `codesign --verify --deep --strict` and check that the ARM64 executable reports `cryptid 0`. Keep the archive, browser profile, reference frames and captures in private local storage.

Serve the built site and its prepared guest disk on loopback. Copy a closed Chrome profile for the same origin and disk. Start at the Home screen with diagnostics enabled and the clock fixed at 1x.

```sh
lab=$(mktemp -d)
cp -cR "$CLOSED_PROFILE" "$lab/profile"
PANEL_URL='http://127.0.0.1:18542/?cpus=6&panelScale=2&diagnostics=quiet' \
  START_SCREEN=home REPLAY_WORKLOAD=nimiq-pay \
  GUEST_APP_BUNDLE="$PRIVATE_APP_BUNDLE" PANEL_OCR_DIR="$PRIVATE_OCR_DIR" \
  node experiments/latency/replay.mjs "$lab/profile" "$PRIVATE_REFERENCES" "$lab/run" 1
```

The importer submits the bundle through the stock iDroid installer inbox. The workload waits for the inbox entry to disappear and checks the installed executable against the archive. It then finds the icon by OCR and launches it with a trusted SpringBoard touch. Launch passes when a captured frame shows **Get Started** plus **Login** or **promo code**, and guest diagnostics find a process for the matching executable. The timer starts at pointer release and ends at the canvas submission time of the first matching frame captured by the workload.

[Prior run evidence](prior-run.json) records all 409 archive files in the installed bundle container. The inbox ticket remained with an empty Payload directory. The prepared disk has the stock executable and the `dev.idroid.installd` RunAtLoad and KeepAlive job in the launchd cache. The launchd log shows the daemon running. The daemon moves the bundle before rebuilding the LaunchServices database and checking registration. The saved files place the hold after the move. They do not identify which registration call was still in progress.

[Stock replay](stock-replay.json) queued the app in 2.73 seconds and stopped with the ticket still pending after 240.33 seconds. It made no launch gesture. The browser closed before a post-import disk flush, so its saved overlay does not resolve the last live installer stage.

[Directed-condition replay](directed-replay.json) delivered the FIFO wake and observed the payload move about 3.05 seconds after the queue acknowledgement. The ticket remained empty and pending at 240.52 seconds. LaunchServices had a runnable worker and other workers waiting in CoreServices store operations. The two main Mach waits were receive-only. The captures did not return a pthread condition wait or identify a Mach service deadlock. BusyBox `pidof` missed the installer name during that run. The updated trace uses the kernel process name from `ps`.

For the directed-condition control, serve a private copy of the hosted site at a new loopback origin. Use the directed-condition ikernel and regenerate the runtime and translation build IDs. Start with a fresh Chrome profile. Add `suspend=1` to the panel URL and set `GUEST_APP_INSTALL_TRACE=1 SAVE_VM=1` for the replay. The trace logs the FIFO wake, bundle placement, daemon CPU ticks and open LaunchServices store file sizes and modification times. On timeout it captures guest thread stacks and the replay saves the running guest. Keep the trace and profile private. The ikernel dump includes each guest syscall or trap number and up to 32 frame-pointer addresses. Resolve those against the dyld cache of the tested firmware.

After the replay prints the `saved` event and Chrome exits, copy the closed profile to a new private directory. Use the same panel URL and archive, set `GUEST_APP_INSTALL_CONTINUE` to the previous run's `installer-ticket.json`, and pass a new output directory. Set `GUEST_APP_INSTALL_WAIT_MS` to the time in milliseconds to observe the pending install after restore. The replay uses the same inbox ticket and records the active wait across both runs.

The [checkpoint run](directed-checkpoint.json) verified that the installer was waiting for a synchronous reply from the LaunchServices database rebuild. An `lsd` worker was still in `__LSCreateRegistrationData` when sampled at the 240.40-second timeout. The trace did not find matching open store files, so it could not measure database publication. The guest saved with the app in its container and the inbox ticket still pending. No launch gesture was sent.

The [continuation](directed-continuation.json) failed during reattach with `kwtty: the kernel exited`. The file index, build pin, six-vCPU configuration and detachable session metadata verified offline. The SDK reported worker startup, then the tty connection was aborted as the guest endpoint shut down. The replay captured no kernel stderr that explains the exit. Both attempts used copies of the saved profile. The original checkpoint remains intact.

iDroid v0.4 and the current main branch both use the same LaunchServices rebuild call after moving a bundle from the inbox. The documented workflow offers no incremental registration option. The extended control uses a fresh guest, the unchanged archive and the same inbox. It waits up to 19 minutes at 1x in one session and saves after the outcome. [iDroid v0.4 installer](https://raw.githubusercontent.com/tiann/iDroid/v0.4/guest/installer/idroid-installd.m) · [iDroid main installer](https://raw.githubusercontent.com/tiann/iDroid/main/guest/installer/idroid-installd.m)

In the extended run, the inbox cleared after 263.44 s. OCR found Nimiq Pay on SpringBoard, and launchd started the app after the trusted touch. Its executable still mapped from the verified container at the 120 s UI deadline. The 780 × 1688 framebuffer showed a white app window with no onboarding text. The crash log recorded 169 distinct WebContent processes trapping during JavaScriptCore initialization. The app failed the launch-to-UI test. [Extended run and framebuffer digest](cold-extended.json)
