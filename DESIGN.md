---
name: UniOS
description: iOS userspace booting in a desktop browser tab, shown on an optics bench.
colors:
  bench: "#edf1f5"
  ink: "#0b1b2b"
  ink-muted: "#44566a"
  rail: "#c7d3df"
  rail-edge: "#aebccb"
  caustic: "#0f8ea1"
  caustic-bright: "#3fc5d8"
  caustic-text: "#0a6b79"
  glass: "rgba(255, 255, 255, 0.58)"
  glass-edge: "rgba(255, 255, 255, 0.95)"
  glass-line: "rgba(11, 27, 43, 0.1)"
  hover-wash: "rgba(11, 27, 43, 0.06)"
  screen-cover: "#050b12"
  cover-title: "#c9d6e3"
  cover-note: "#8aa0b3"
  bezel: "#0b1b2b"
  white: "#ffffff"
typography:
  wordmark:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.035em"
  headline:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "clamp(34px, 2.8vw, 42px)"
    fontWeight: 600
    lineHeight: 1.06
    letterSpacing: "-0.035em"
  figure:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.035em"
    fontFeature: "tnum"
  title:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 600
    letterSpacing: "-0.02em"
  body:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-0.005em"
    fontFeature: "tnum"
  body-small:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "13.5px"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1
  name:
    fontFamily: "Onest, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  value:
    fontFamily: "JetBrains Mono, ui-monospace, Menlo, monospace"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  meter: "2px"
  well: "10px"
  slide: "16px"
  screen: "36px"
  phone: "46px"
  lens: "98px"
  lens-narrow: "82px"
  pill: "999px"
spacing:
  gutter: "24px"
  gap: "48px"
  lens-pad-x: "64px"
  lens-pad-y: "52px"
  bezel: "10px"
  notes-width: "290px"
  panel-width: "400px"
  slide-pad: "22px"
  row-gap: "9px"
components:
  slide:
    backgroundColor: "{colors.glass}"
    textColor: "{colors.ink}"
    rounded: "{rounded.slide}"
    padding: "18px 20px"
  lens:
    rounded: "{rounded.lens}"
    padding: "52px 64px"
  phone:
    backgroundColor: "{colors.bezel}"
    rounded: "{rounded.phone}"
    padding: "{spacing.bezel}"
  screen-cover:
    backgroundColor: "{colors.screen-cover}"
    textColor: "{colors.cover-title}"
    rounded: "{rounded.screen}"
    padding: "28px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "30px"
  button-ghost-hover:
    backgroundColor: "{colors.hover-wash}"
  button-solid:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "0 12px"
    height: "30px"
  button-light:
    backgroundColor: "{colors.white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "0 18px"
    height: "40px"
  segment:
    backgroundColor: "{colors.hover-wash}"
    rounded: "{rounded.pill}"
    padding: "2px"
  segment-option:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "7px 12px"
  segment-option-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.white}"
  dialog:
    backgroundColor: "{colors.bench}"
    textColor: "{colors.ink}"
    rounded: "{rounded.slide}"
    padding: "22px"
    width: "min(440px, calc(100vw - 32px))"
---

# Design System: UniOS

## Overview

**Creative North Star: "The Optics Bench"**

UniOS is laid out like a lab optics bench. A pale, cool bench surface carries one horizontal rail. Everything on the page is mounted on that rail: a glass slide of expectations on the left, a tall glass lens holding the phone in the centre, and the wordmark, headline and a glass slide of settings on the right. The running phone is the specimen under the lens. Everything else is apparatus around it, quiet and translucent, so the eye goes back to the screen.

The material is glass. Every container is a translucent fill with a bright top edge, a hairline rim, a backdrop blur and a soft dropped shadow. The same material shows up in the brand: the "iOS" in the wordmark is CSS-only liquid glass, clear letters with a faint white fill, a hairline rim, one specular highlight across the top and a soft dropped shadow, the same recipe as the glass slides. Colour is held back. Ink and grey do the structural work, and caustic cyan marks live state only: the download meter on the screen cover, the progress dot, the boot meter, the elapsed time and the finished figure.

The page has a light theme and a dark theme with the same structure. Light is a frosted bench in daylight. Dark is the same bench at night (#0a1420), where glass becomes a faint white tint and the cyan glows.

**Key Characteristics:**
- One horizontal rail at 62% height behind the three mounted columns on wide screens.
- Glass slides with a bright top edge, 16px corners and a 16px blur.
- A tall glass lens, a rounded rectangle concentric with the phone bezel, with a white centre glow around it.
- Caustic cyan reserved for live state.
- Onest throughout with tabular figures. JetBrains Mono only for machine readouts.
- A clear-glass "iOS" in the wordmark, built from the same recipe as the glass slides.

## Colors

A cool, near-monochrome ink-on-frost palette. One cyan carries live state, and the wordmark's "iOS" is clear glass with no hue.

### Primary
- **Caustic Teal** (caustic): live-state marks on the light bench: the progress dot, the boot meter fill, focus rings and checkbox accents. In dark theme the token resolves to Caustic Cyan.
- **Caustic Ink** (caustic-text): live and done text on the light bench: the elapsed boot time and the finished boot figure. It is darker again so small cyan text stays legible on pale glass. In dark theme it resolves to Caustic Cyan (#3fc5d8).
- **Caustic Cyan** (caustic-bright): the download meter and percentage on the screen cover, text selection, and `caustic` in dark theme. It is light caught through the lens.

### Secondary
- **Glass Type** (wordmark "iOS"): a 180deg white gradient clipped to the letters, 0.85 to 0.3 to 0.6 alpha in light and 0.22 to 0.04 to 0.12 in dark, with a 1px rim (rgba(11, 27, 43, 0.3) light, rgba(255, 255, 255, 0.45) dark). No hue: the letters read as clear glass over the bench.

### Neutral
- **Frost Bench** (bench): the page ground and dialog surfaces. Dark: #0a1420.
- **Deep Ink** (ink): body text, headlines, selected segments and solid buttons. Dark: #e8eef5, with the solid button text flipping to the bench.
- **Slate Ink** (ink-muted): secondary text, ledes, notes, row keys and unselected segments. Dark: #9fb0c2.
- **Rail Grey** (rail, rail-edge): the rail body and its bevelled edges. Rail Edge also tints scrollbars. Dark: #1d2e42 and #2a4058.
- **Glass** (glass, glass-edge, glass-line): the slide fill, its bright rim and top highlight, and hairline dividers inside glass. Dark: white at 0.06, 0.18 and 0.1.
- **Hover Wash** (hover-wash): ghost hover, segment track and log well. Dark: white at 0.07.
- **Screen Cover** (screen-cover, cover-title, cover-note): the boot cover inside the phone stays dark in both themes, because it stands in for an unlit display.

### Named Rules
**The Caustic Rule.** Cyan means something is running or finished. It never decorates static content, headings or buttons. Cyan text uses caustic-text; dots, fills and rings use caustic.

**The Clear Glass Rule.** The "iOS" in the wordmark is clear glass, not tinted. It carries no hue of its own.

## Typography

**Display Font:** Onest (with system-ui, sans-serif), self-hosted variable 100-900
**Body Font:** Onest
**Label/Mono Font:** JetBrains Mono (with ui-monospace, Menlo, monospace), 400-500, for machine values and the guest log only

**Character:** One geometric-humanist sans with tight negative tracking at large sizes. Tabular figures are on for the whole document, so timings and clocks do not jitter as they tick.

### Hierarchy
- **Wordmark** (700, 30px, line-height 1, -0.035em, 26px below): "Un" in ink, "iOS" in liquid glass. Once per page, smaller than the headline.
- **Headline** (600, clamp(34px, 2.8vw, 42px), 1.06, -0.035em, balanced wrap): the page h1. 32px under 520px wide.
- **Figure** (600, 34px, 1.05, -0.035em): the large expectation numbers ("1 min 35 s", "2.8 s"). 26px on medium windows.
- **Title** (600, 19px, -0.02em): dialog heads. The cover title uses 500 at 17px.
- **Body** (400, 15px, 1.55, -0.005em): ledes and running text, with the lede capped at 40ch.
- **Body small** (400, 13.5px, 1.55): expectation explanations and cover notes (cover notes capped at 26ch).
- **Label** (500, 13px): buttons, segments, row keys (400) and summaries. The expectations slide heading is visually hidden; the large figures carry the slide.
- **Name** (500, 13px, 1.4): human-readable names in the settings rows, such as the disk name.
- **Value** (JetBrains Mono 400, 12px, 1.4): display status and storage readout. The log uses 11px.

### Named Rules
**The Tabular Rule.** Every number on the page uses tabular figures. Time is the product's main promise, so its digits must hold still.

**The Mono Is Machine Rule.** Monospace is only for readouts the machine produces. Labels, names and prose stay in Onest.

## Layout

On wide windows (1280px and up) the page is a centred three-column grid: notes (290px), the lens (auto width), and the panel (400px), with a 48px column gap and a 24px gutter. The grid fills the viewport height and centres its content vertically. The rail is an absolutely positioned 14px band at 62% of the height, behind every column. The phone screen height is solved from both viewport height and remaining width, keeping a 390:844 aspect ratio and a 420px minimum.

From 900px to 1279px the notes slide moves into the right column under the headline, the rail is hidden, and the lens becomes sticky at the gutter. Below 900px wide, or in any portrait window, the page becomes a single column of up to 560px: intro, expectations, lens, panel. The gutter drops to 16px, the lens padding to 36px by 40px, and the lens becomes a rounded rectangle hugging the phone. Under 520px the bezel thins to 6px, the phone corner to 32px and the lens padding to 20px by 22px.

Rhythm inside slides is small and even: 22px slide padding, 20px between expectation items with a hairline between them, and a 9px by 18px key-value grid in the settings slide. Action buttons wrap with 6px gaps.

## Elevation & Depth

Depth comes from layered glass, not stacked cards. Each mounted object casts a soft, low, negatively spread shadow onto the bench, and each has an inset top highlight that reads as a polished edge. Backdrop blur makes the rail visible but softened through slides and the lens. Shadow colour comes from an ink RGB triplet (11, 27, 43 in light, pure black in dark), so shadows tint toward the bench and never go grey.

### Shadow Vocabulary
- **Slide** (`box-shadow: inset 0 1px 0 var(--glass-edge), 0 18px 40px -20px rgba(11, 27, 43, 0.4)`): expectation and settings slides, and dialogs (outer part only).
- **Lens** (`box-shadow: inset 0 2px 0 var(--glass-edge), inset 0 -18px 40px -20px rgba(11, 27, 43, 0.25), 0 30px 60px -28px rgba(11, 27, 43, 0.55)`): the lens, the deepest object on the bench.
- **Phone** (`box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1), 0 20px 40px -18px rgba(11, 27, 43, 0.6)`): the bezel inside the lens.
- **Rail** (`box-shadow: 0 6px 10px -6px rgba(11, 27, 43, 0.35)`): the rail's contact shadow.
- **Wordmark glass** (`filter: drop-shadow(0 2px 2px rgba(11, 27, 43, 0.18))`): lifts the glass letters off the bench.

### Named Rules
**The Mounted Glass Rule.** A container on the bench is glass: translucent fill, bright top edge, blur, soft dropped shadow. Opaque cards with hard borders do not belong on the bench.

## Shapes

Corners grow with the size of the object. Hairline wells use 2px and 10px, glass slides and dialogs use 16px, the screen uses 36px and the bezel 46px, concentric with each other. The lens is a rounded rectangle whose corner is the phone radius plus the vertical lens padding (98px on wide windows, 82px in one column, 52px under 520px), so it stays concentric with the bezel. Every interactive control is a full pill (999px): buttons, segment tracks, segment options and the reload button. Borders are 1px hairlines in glass-edge or glass-line, never heavier. The progress marker is an 8px cyan dot.

## Components

### Buttons
Small, quiet pills that sit inside glass without competing with the phone.
- **Shape:** full pill (999px), 30px tall, 0 12px padding, 13px Onest 500.
- **Ghost (default):** transparent with a glass-line hairline and ink text. Hover fills with Hover Wash. Active nudges down 1px.
- **Solid:** ink fill and border with white text (inverted in dark). Used once per dialog for the committing action ("Choose folder", the confirm button).
- **Light:** 40px white pill with ink text and 0 18px padding, only on the dark screen cover ("Reload" after failure).
- **Disabled:** 0.4 opacity, no hover fill, no press nudge.
- **Transitions:** background over 0.2s on the expo-out ease `cubic-bezier(0.16, 1, 0.3, 1)`.

### Segmented Controls
- **Style:** a Hover Wash pill track with 2px padding holding pill options of 13px Onest 500, padding 7px 12px, in Slate Ink.
- **State:** the selected option (`aria-pressed="true"`) fills with ink and white text. Hover darkens unselected text to ink. Disabled options fade to 0.45, but the selected one keeps full opacity so the current value stays readable.

### Glass Slides
- **Corner Style:** 16px.
- **Background:** Glass with a 16px backdrop blur and 1.4 saturation.
- **Shadow Strategy:** the Slide shadow.
- **Border:** 1px glass-edge.
- **Internal Padding:** 22px for the expectations slide, 18px 20px for the settings slide.

### Expectation Ruler
A numbered list inside the left slide. Each item pairs a large Figure ("1 min 35 s") with a short label and a body-small explanation, separated by glass-line hairlines. While booting, the first item shows a 4px meter whose caustic fill scales on X over 1s linear, plus a live 13px/600 elapsed time in caustic-text. When boot finishes, the figure turns caustic-text. The slide heading exists for screen readers only.

### The Lens
The signature object. A tall rounded rectangle concentric with the bezel (corner = phone radius plus vertical padding, 98px on wide windows) with 52px vertical and 64px horizontal padding. Its fill is a white radial glow (70% by 55% at 50% 42%, white 0.55 fading out by 70%) over a 170deg gradient from white at 0.9 down to rail grey at 0.55, with a 6px backdrop blur. The glow puts the brightest glass behind the screen. It holds the dark phone bezel and screen. When iOS reaches Home, a one-time diagonal highlight sweeps across the lens (1.6s, expo-out). The sweep is turned off for reduced motion.

### Screen Cover
Fills the screen while booting or after failure. It is always dark (#050b12) whatever the theme. It stacks a download meter, a 17px title and a 26ch note, centred. On a first boot from the hosted disk, the meter is a 4px track (rgba(201, 214, 227, 0.16)) up to 200px wide, centred on the text axis, with a Caustic Cyan fill that scales on X over 0.4s linear and a 13px/600 cyan percentage hung 12px off its right end. Returning visits and your own disk show no meter. When iOS draws its first frame and the cover fades, the status line under the headline carries the percentage ("Booting iOS · 72% downloaded") until Home. On completion it fades out with an 8px blur over 0.6s.

### Liquid-Glass Wordmark
"Un" is set in ink. "iOS" has transparent fill with a faint white gradient clipped to the text, a 1px rim at ink 0.3 (white 0.45 in dark) and a soft drop shadow. One pseudo-element copy adds a specular highlight across the top. It is CSS only, with no image or SVG.

### Links
Links inherit the text colour. The underline sits 3px below at 55% of the text colour (`color-mix`) and goes full strength on hover.

### Inputs / Fields
Native controls only: checkboxes take `accent-color` caustic. Focus anywhere is a 2px caustic outline, 3px offset, with 6px rounding (1px offset and pill rounding inside segments).

### Dialogs
Bench-coloured, 16px corners, 22px padding, glass-edge hairline and the Slide shadow, over a backdrop of ink at 0.45 with a 4px blur. The head row pairs a 19px title with a ghost Close button.

## Do's and Don'ts

### Do:
- **Do** mount new content as a glass slide on the bench: Glass fill, 1px glass-edge, 16px corners, 16px blur, the Slide shadow.
- **Do** reserve caustic for running or finished state: meters, progress dot, elapsed time, done figure, focus. Set cyan text in caustic-text.
- **Do** keep every interactive control a full pill (999px) at 30px, with ghost as the default and one solid per decision.
- **Do** keep tabular figures on every number. Put machine readouts in JetBrains Mono at 12px and names in Onest 500 at 13px.
- **Do** define every colour for both themes through the custom properties, and keep the screen cover dark in both.
- **Do** keep screen (36px) and bezel (46px) corners concentric, and keep the lens concentric with them: its corner is the phone radius plus its vertical padding.

### Don't:
- **Don't** tint the "iOS" letters of the wordmark. They stay clear glass.
- **Don't** put opaque cards, heavy borders or hard offset shadows on the bench.
- **Don't** use cyan for decoration, headings or buttons.
- **Don't** imitate Apple's branding. The liquid glass is UniOS's own wordmark treatment, not an Apple asset.
- **Don't** give the phone screen a light cover. It stands in for an unlit display.
