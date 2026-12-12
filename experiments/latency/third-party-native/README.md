# Native third-party compatibility control

This control uses Austin Zheng's unchanged MIT-licensed iOS-2048 sample at commit `7c0840a0f7bd77b01d6a36778a253f8f4b2e6529`. It is a small offline Objective-C/UIKit app. The first screen has a native **Play Game** button. Gameplay presents a native 4 by 4 tile board controlled by `UISwipeGestureRecognizer`, so launch and interaction can be verified without WebContent or network access.

The private checkout remained clean after the build. Xcode 27 cannot accept the upstream iOS 7.0 deployment target, so the build command overrides only `IPHONEOS_DEPLOYMENT_TARGET=15.0` and `ARCHS=arm64`; no upstream file changes. Automatic signing selected an existing local Apple Development identity and unexpired wildcard development profile. The command did not use `-allowProvisioningUpdates`.

The signed Release app passed `codesign --verify --deep --strict`. It is a thin ARM64 iPhoneOS Mach-O, version 1.0, minimum iOS 15.0, with `cryptid 0`. Its unchanged 2015 UIKit lifecycle does not, however, produce a launchable modern-device app when compiled by Xcode 27: the real guest rejected it because apps built with this SDK require a UIScene lifecycle. It is therefore a preserved failed stock candidate, not a passing UniOS compatibility control. [Provenance](provenance.json) · [Build result](build-result.json)

## Private build

```sh
git clone https://github.com/austinzheng/iOS-2048.git "$PRIVATE_CLONE"
git -C "$PRIVATE_CLONE" checkout 7c0840a0f7bd77b01d6a36778a253f8f4b2e6529
xcodebuild \
  -project "$PRIVATE_CLONE/NumberTileGame/NumberTileGame.xcodeproj" \
  -scheme NumberTileGame -configuration Release -sdk iphoneos \
  -destination 'generic/platform=iOS' -derivedDataPath "$PRIVATE_DERIVED_DATA" \
  -jobs 1 build CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$LOCAL_TEAM" \
  CODE_SIGN_IDENTITY='Apple Development' ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
  IPHONEOS_DEPLOYMENT_TARGET=15.0 COMPILER_INDEX_STORE_ENABLE=NO
```

Keep the clone, DerivedData, signed app, result bundle, browser profile, guest frames and logs private. Do not copy firmware-derived content into this directory.

## Offline workload checks

```sh
node --test experiments/latency/third-party-native/test/workload.test.mjs
node --check experiments/latency/third-party-native/run.mjs
```

The runner accepts only a private `/tmp` app bundle and profile, the exact bundle identifier and executable hash above, a loopback origin and an expected build ID. It uses the normal file input and stock iDroid installer. Acceptance requires a trusted SpringBoard icon tap, a running matching executable, visible **Play Game**, a trusted button tap, a visible score/tile board, and a trusted swipe that changes a later guest frame. Raw evidence remains private; only hashes and aggregate results belong here.

The upstream board screenshot passes the same central-board contrast gate used by the runner: grayscale mean `0.725968` and standard deviation `0.174835`. A move is accepted only when the central board crop hash changes; a status-bar-only frame change cannot pass. [Offline fixture result](fixture-result.json)

## Guest attempts

The first fresh-profile attempt reached a healthy SpringBoard Home frame but performed no import and no input. It timed out because this runner supplied only `home.png` to the shared panel observer, while that observer also reads the Settings and General templates. The resulting undefined-template exception produced a misleading repeated panel-disconnect message. The private failure JSON and frame are pinned in [the aggregate result](result.json).

The corrected runner loads all three required templates. Its retained-profile path also validates the exact origin/build before Chrome starts, requires the stock importer and boot module to byte-match the repository sources, accepts the saved General UI, returns to a resolved Home UI, and requires the installer FIFO, its `idroid-installd` reader and `lsd` before queuing the app. A small isolated loopback proxy in [serve-retained.mjs](serve-retained.mjs) adds only the stock importer entry and asset to the otherwise matching local panel; it does not alter guest code, validation or memory protection.

The stock retained run restored the expected General checkpoint, returned to Home, queued the app in `933.805 ms`, and completed stock registration with the exact executable digest in `271115.180 ms`. The real NumberTileGame icon was visible on SpringBoard's second page. Four trusted touch events delivered the page swipe and icon tap. The app transiently started as PID 251, then BaseBoard rejected it because a UIScene lifecycle is required for apps built with the installed SDK; it ended on signal 5 before presenting **Play Game**. The SpringBoard frame remained byte-identical, so no board or board move was claimed. Chrome closed after about `411000 ms`, the exclusive guest slot was released, and the original 18575 server was restored. Exact private evidence hashes and both failed attempts are isolated in [stock-result.json](stock-result.json); [result.json](result.json) is the overall experiment state.

## Minimal UIScene port

The follow-up candidate applies [a 37-line patch](uiscene-port.patch) to the same pinned MIT source. It changes only the app/scene lifecycle declaration and Info.plist scene manifest required by the installed SDK. The game controller and model remain byte-identical to upstream. The separate signed iphoneos build succeeds with one compile job, passes strict signature verification, contains the `F3HSceneDelegate` Objective-C class and `Main_iPhone` scene storyboard declaration, and remains thin ARM64 with `cryptid 0`. Its exact patch, source and product hashes are recorded in [uiscene-build-result.json](uiscene-build-result.json). The stock rejection remains separate and unchanged.

The ported acceptance passed on a new clone of the original retained profile. Restore reached the saved General UI and returned Home. Stock registration verified the exact ported executable after `281995.741 ms`. Trusted inputs moved to SpringBoard's second page, tapped the real icon, tapped **Play Game**, and swiped left on the native board. The app ran as PID 5379. The launch view appeared `6285.880 ms` after the icon tap. Before the move the visible board showed score 0 with two `2` tiles; after the move it showed score 4 with `4` and `2` tiles. Both the full frame and central board crop changed. SpringBoard PID 217, backboardd PID 226 and lsd PID 427 survived. Chrome closed after about `315000 ms`, the slot was released, and the original 18575 server was restored. The distributable aggregate is [uiscene-result.json](uiscene-result.json); raw guest frames and logs stay private.
