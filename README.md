# <img src="assets/icon.svg" alt="" width="36" height="36" align="absmiddle"> UniOS

Real iOS in a browser tab. UniOS boots Apple's iOS userspace (iPhone14,7, build 24B156) on a Linux kernel compiled to WebAssembly. Open [unios.run](https://unios.run), wait for the Home screen and tap into Settings. Everything runs on your computer. Nothing is streamed from a server.

UniOS is the iOS sibling of [Undroid](https://undroid.run), which runs Android 16 the same way. The kernel in the browser is [Unkernel](https://unkernel.dev) by [@_pi0_](https://x.com/_pi0_). The layer that lets Linux run iOS binaries is [iDroid](https://idroid.run) by [tiann](https://github.com/tiann). [SOURCES.md](SOURCES.md) lists everything UniOS builds on, with pinned revisions and licenses.

In Chrome on an M2 Pro, iOS reached Home in about 82 seconds with an initialized disk and resumed a suspended session in about 3 seconds. The first visit downloads about 1.2 GB, which your browser keeps for next time. Opening Settings took about 11 seconds and Safari took 18. Across [100 taps between Settings and General](experiments/latency/compiler/guest-next/results/xtlb-100.summary.json), the median time to the next screen was 2.5 seconds. Use desktop Chrome or Edge. Expect slow screens, missing features and crashes.

## Roadmap

### Available now

- [x] Boot Apple's iOS userspace in a desktop Chrome or Edge tab, on [Unkernel](https://unkernel.dev) with [iDroid](https://idroid.run)'s Darwin layer.
- [x] Open [unios.run](https://unios.run) and iOS starts booting. There is nothing to install and no disk to pick.
- [x] Stream the disk in the order iOS reads it at boot. Your browser keeps every downloaded piece, so later visits read the disk locally.
- [x] Follow the download and the elapsed boot time while you wait.
- [x] Tap with your mouse, scroll with the wheel and press Home. Open Settings, go into General and back.
- [x] Keep your changes in a private overlay in this browser. Suspend also saves memory, so the next visit resumes the same app.
- [x] Save the disk, take a screenshot, reboot or erase iOS from the settings panel.
- [x] Choose 2, 4 or 6 CPUs, 1536 or 2560 MB of memory and a 1×, 2× or 3× display. The guest clock defaults to full speed. Select ⅛ manually or open with `?adaptiveClock=1` to test slower timing.
- [x] Boot your own prepared disk from a chunk folder or an ext4 image, or drop it onto the page.
- [x] Read the guest log on the page.
- [x] Host your own copy on Cloudflare Workers and R2, or run it on a Mac with the local launchers.

### Coming soon

- [ ] Get a response to a tap in about one second.
- [ ] Launch apps at full guest clock speed without iOS killing them during startup.
- [ ] Go back to the Home screen from inside an app without crashing the compositor.
- [ ] Test every built-in app beyond Settings and publish what works.
- [ ] Type with your keyboard.
- [ ] Reduce the first download and shorten the wait to the Home screen.
- [ ] Bring your own firmware: import an IPSW and prepare the disk inside the browser.

### Ideas

- [ ] Install your own unencrypted IPA.
- [ ] Let an AI agent tap, take screenshots and read logs and the shell, as [Undroid](https://undroid.run) does.
- [ ] Give iOS apps internet access through a relay.
- [ ] Hear iOS sound in the tab.
- [ ] Render with the GPU through WebGPU.
- [ ] Rotate the phone to landscape and share the clipboard with your computer.
- [ ] Run in Firefox, Safari and mobile browsers.

## Run it

### In your browser

Open [unios.run](https://unios.run) in desktop Chrome or Edge. The page needs WebAssembly threads and cross-origin isolation, which the site sets. Keep the tab open until the icons appear.

### On your own Cloudflare account

Needs Node 24, pnpm and the runtime files from a tested installation.

```sh
pnpm install --frozen-lockfile
pnpm build:hosted "$UNIOS_RUNTIME"
pnpm check:hosted
pnpm deploy:hosted
```

The prepared disk is packed and uploaded to R2 separately. [Hosting instructions](experiments/hosted/README.md) cover the disk, the tested [Cloudflare bundle](artifacts/unios-cloudflare.zip) and the release measurements.

### On a Mac

Run this command from the repository root.

```sh
experiments/boot-ui/open-prepared.command
```

If your [private iPhone14,7 / 24B156 disk](experiments/launchd/first-boot/README.md) is missing, the command prints where to put it. Otherwise it opens iOS in its own Chrome window. The first boot registers apps and can take several minutes. [Local launchers and downloads](experiments/boot-ui/README.md)

## How it works

Unkernel runs an ARM64 Linux kernel compiled to WebAssembly inside the tab. On top of Linux, iDroid's ikernel loads iOS Mach-O binaries and answers their Darwin system calls, including Mach IPC. launchd starts as the first process and brings up SpringBoard and the system daemons. iOS draws in software into a shared framebuffer, which the page paints onto a canvas. Taps and scrolls go back to iOS as touch events.

A Cloudflare Worker serves the disk from R2 as 64 MiB Zstandard packs, stored in the order iOS reads them at boot. A service worker answers the guest's disk reads, keeps every chunk in the browser's Cache Storage and writes your changes to a private overlay.

## Docs

- [RESEARCH.md](RESEARCH.md): feasibility report, ranked blockers and milestones
- [COMPATIBILITY.md](COMPATIBILITY.md): what ikernel needs from the host and what Unkernel provides
- [CPU-MILESTONE.md](CPU-MILESTONE.md): the first ARM64e and Darwin clock experiments
- [SOURCES.md](SOURCES.md): source pins, licenses and alternatives
- [experiments/README.md](experiments/README.md): firmware-free reproduction

## License

GPL-3.0-or-later, as in [LICENSE](LICENSE). Some files are under other licenses. The kernel builds in `artifacts/` include Linux under [GPL-2.0](artifacts/GPL-2.0.txt), with their sources and notices in [artifacts/README.md](artifacts/README.md). `experiments/hosted/disk-zstd.mjs` is MIT and BSD-3-Clause, and the fonts in `experiments/hosted/fonts/` are under the SIL Open Font License. [SOURCES.md](SOURCES.md) lists the upstream licenses.

iOS and iPhone are trademarks of Apple Inc. UniOS is not affiliated with Apple.

Created in [T3 Code](https://t3.codes).
