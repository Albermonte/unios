# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Developers and tech enthusiasts who arrive at unios.run from a social post or Hacker News. They are curious to watch iOS boot in a browser tab and to poke at it for a few minutes. Most use a desktop browser.

## Product Purpose

UniOS boots Apple's iOS userspace in a desktop Chromium tab, on a Linux kernel compiled to WebAssembly. Visitors do not install or select anything: the site mounts a prepared disk and boots it. Success means a visitor waits through the boot, reaches the Home screen and opens an app.

## Positioning

Real iOS userspace (iPhone14,7 / 24B156) runs locally in the visitor's browser. It is not a cloud stream, not a video and not a look-alike skin.

## Operating Context

- In Chrome on an M2 Pro, an initialized boot takes about 95 seconds and resume takes about 3 seconds. The first visit downloads about 1.2 GB, which the browser keeps.
- Opening Settings took about 12 seconds and Safari took 18. The median time between Settings screens was 2.8 seconds across 100 taps.
- Changes stay in the visitor's browser profile. Suspend saves the session.
- Requires desktop Chrome or Edge with cross-origin isolation.

## Capabilities and Constraints

- Settings: CPUs (2/4/6), memory (1536/2560 MB), resolution (1×/2×/3×), guest clock (adaptive/full/one-eighth).
- Actions: Home, Suspend, Save disk, Screenshot, Reboot, Erase, and using your own prepared disk.
- The experiment is slow and unstable. The site must state boot time, tap latency and experimental status up front.

## Brand Commitments

- Sibling of Undroid (~/proyectos/undroid-a16): same structure, a phone stage beside a settings column, with UniOS's own palette and personality.
- Logo: the wordmark "UniOS" with the "iOS" part rendered in a liquid-glass effect. It replaces the earlier fuchsia "U" icon (assets/icon.svg).
- iOS is an Apple trademark. UniOS is not affiliated with Apple and must not imitate Apple's branding.

## Evidence on Hand

- Measured timings in evidence/hosted/ and experiments/hosted/README.md.
- No testimonials, user counts or press. Do not invent them.

## Product Principles

- Honest about speed: set expectations before the visitor waits.
- The running phone is the hero. Everything else supports it.
- Zero setup by default. Advanced controls stay available, not prominent.
