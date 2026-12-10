<img src="assets/icon.svg" width="64" height="64" alt="">

# UniOS

UniOS runs iOS userspace in desktop Chromium. Cloudflare serves the runtime. Each visitor opens their own prepared firmware disk, which stays on their device. On an M2 Pro, the tested bundle reached Home in 113 seconds with initialized iOS Data. The first Settings → General tap took 6.22 seconds. [Measurements](evidence/hosted/interpreter/hosted-release.ndjson)

Start with the [Cloudflare bundle](artifacts/unios-cloudflare.zip) and [hosting instructions](experiments/hosted/README.md). The bundle includes the static site, deployment configuration and runtime source package. [Firmware preparation](experiments/launchd/README.md)

## Local experiments

[Initialize iOS during local setup](experiments/boot-ui/setup-ios.command) after preparing your firmware and browser runtime. This boots iOS in headless Chrome under your account, waits for the Home icons and saves your initialized disk. Run it before you need the interactive window. The prepared launcher also runs setup automatically when the disk is missing. [Requirements and commands](experiments/boot-ui/README.md#initialize-your-local-installation)

[Open the prepared iOS installation on this Mac](experiments/boot-ui/open-prepared.command). Two empty Chrome profiles started new Linux and iOS processes. Home appeared in **1 min 42 s** through the installed launcher and **1 min 47 s** in the first trial. The launcher reached Settings in **2 min 4 s** and General in **2 min 16 s** from navigation. The disk preserves this installation's app registration and icon caches. The original first boot, which generated that state, took 7 min 17 s to reach Home. [Preparation and cold-boot measurements](experiments/launchd/first-boot/parallel/README.md)

[Open optimized iOS on the development Mac](experiments/boot-ui/open-first-boot.command). With blank iOS Data, Home appeared in **7 min 17 s** on six vCPUs and 2.5 GiB of RAM, or 8 min 24 s on four vCPUs. The private checkpoint reopened Home in **6.0 s**. Settings opened 20.4 s after a tap on the restored Home screen. The six-vCPU launcher option reopened General in 5.5 s and returned to the Settings list in 6.1 s. The Home button can restart the software compositor. [Fresh-boot measurements and limits](experiments/launchd/first-boot/README.md)

[Open iOS on the development Mac](experiments/boot-ui/open-ios.command). Chrome runs Apple's iPhone14,7 / 24B156 userspace locally. The dedicated window is running the built-in Settings app. Click **Suspend** before closing to reopen the same app and desktop session. [Panel controls](experiments/boot-ui/README.md)

With previously initialized iOS Data, the corrected iDroid `af443779` build booted to SpringBoard in 8 min 15 s. Starting with blank iOS Data also builds the device's first-use indexes. [First-boot trials](experiments/launchd/first-boot/README.md) Tapping Settings opened it in 56.1 s, and tapping General opened it in 29.4 s. The same General page reopened from a saved session in **3.7 s**. A 400 ms Back press returned to Settings in 21.4 s with Settings, SpringBoard and backboardd still running under their original PIDs. An independent replay returned to Settings in 16.1 s and reopened General in 17.6 s. [Round trip](evidence/launchd/kwemu-fp16/renderer-roundtrip.ndjson) · [Boot and app launch](evidence/launchd/kwemu-fp16/renderer-block.ndjson) · [Resume and Back](evidence/launchd/kwemu-fp16/renderer-final.ndjson) · [QuartzCore instruction fixes](experiments/launchd/extra-render-op/README.md)

The local demo uses two virtual CPUs, 1536 MiB of guest RAM, a 1170 × 2532 shared framebuffer and an eighth-speed guest clock. Mouse-wheel scrolling moved the real General list by 2,600 pixels by the 20 s observation in the scroll test. At normal clock speed, Home and Spotlight worked, but Settings missed its scene deadline. Interaction still takes tens of wall seconds on this Mac. [Scrolling measurements](evidence/launchd/settings-timing/general-scroll.txt) · [Clock and CPU controls](experiments/launchd/kwemu-fp16/README.md) · [Firmware preparation](experiments/launchd/README.md)

iDroid `f0847dce` runs Apple's device Foundation framework inside Chromium. The real iPhone14,7 / 24B156 test passed all seven native checks with the guest JIT on and off. Two Foundation-linked processes also exchanged Mach message 4242, and the parent reaped the child with exit status 7. Both workloads passed using the clock-only Unkernel build.

[Updated iDroid test and reproduction](experiments/firmware/update/README.md) · [Earlier Foundation milestone and reproduction](experiments/pauth/README.md) · [Firmware preparation](experiments/firmware/README.md) · [CPU milestone and tested kernel](CPU-MILESTONE.md) · [Feasibility report](RESEARCH.md) · [Firmware-free reproduction](experiments/README.md)

Created in [T3 Code](https://t3.codes).
