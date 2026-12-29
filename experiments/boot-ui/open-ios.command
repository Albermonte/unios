#!/bin/zsh -l
set -eu

cd "${0:A:h}/../.."
fail() { print -ru2 -- "$1"; exit 1; }
runtime="${UNIOS_RUNTIME:-$HOME/Downloads/UniOS/iPhone14,7_24B156/browser-f0847dce}"
runtime=${runtime:A}
case "${1:-}" in
  ''|--check|--setup-only) set -- --first-boot --interactive "$@" ;;
  --legacy-prepared) shift; set -- --first-boot --prepared "$@" ;;
  --legacy-desktop) shift ;;
  --first-boot) ;;
  *) print -u2 "Unknown launcher option: $1"; exit 2 ;;
esac
port=18359
cpus=2
ram=1536
disk=full
sdk=sdk-eighth
ikernel=unios-af443779-render
device=16777232
profile_name=ios-desktop
disk_id=5c00b397b7a657f7f3037bc61d091338e7862f002c11e7532158888f230571b1
build_id=7e2595ea49a7bf3441c5b5b343b4cb0c67fedbc0706bfff8456f82aeb557df39
if [[ "${1:-}" == --first-boot ]]; then
  shift
  port=18365
  cpus=4
  ram=2560
  disk=full-nopauth-32bd1195
  sdk=sdk-first-touch-e33fa0c
  device=16777231
  profile_name=ios-first-boot
  disk_id=1ad596db8426e07f6c626a50064548c78355262b8c69ad2db2b65f808b1ce8fe
  build_id=f447692bb865b717e3825ab2aeb92b8e8f45981a7d67551edc599f2a36e780f7
  if [[ "${1:-}" == --six-cpu ]]; then
    shift
    cpus=6
    profile_name=ios-six-cpu
  elif [[ "${1:-}" == --prepared || "${1:-}" == --interactive ]]; then
    prepared_mode=$1
    shift
    port=${UNIOS_PREPARED_PORT:-18371}
    [[ "$port" == <1-65535> ]] || fail 'Set UNIOS_PREPARED_PORT to a local port from 1 to 65535.'
    cpus=6
    disk=installed-six-local-32bd1195
    ikernel=unios-af443779-proc-watch
    profile_name=ios-prepared-six
    build_id=094a0fdde4fc52e854f3dda5c2f97a28f78c6f4bf250adcd873916b98ad8dda4
    if [[ "$prepared_mode" == --interactive ]]; then
      port=${UNIOS_PREPARED_PORT:-18373}
      profile_name=ios-interactive
      build_id=3bb6111405b339a67fec3634726f4f13d5ceb06357255ea0e5c35de1ac681e2c
    fi
  fi
fi
profile="${UNIOS_PROFILE:-$runtime/$profile_name}"
origin="http://127.0.0.1:$port"
url="$origin/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=${cpus}"
ikernel_path="$runtime/$ikernel"
if [[ "$profile_name" == ios-interactive ]]; then
  if [[ ! -e "$runtime/$disk" && "${1:-}" != --setup-only ]]; then
    disk=full-nopauth-32bd1195
    [[ -r "$runtime/$disk/disk.json" ]] || fail "Place your prepared iPhone14,7 / 24B156 disk in $runtime/$disk (see experiments/launchd/first-boot/README.md)."
  fi
  ikernel_path=artifacts/hosted-ikernel.gz
  url+='&panelScale=2&syncLayers=1'
fi
profile=${profile:A}
browser_for_profile() {
  local candidate="$1" lock pid command_line
  [[ -L "$candidate/SingletonLock" ]] || return 1
  lock=$(readlink "$candidate/SingletonLock") || return 1
  pid=${lock##*-}
  [[ "$pid" == <1-> ]] || return 1
  command_line=$(ps -p "$pid" -o command=) || return 1
  [[ " $command_line " == *" --user-data-dir=$candidate "* ]] || return 1
  print -r -- "$pid"
}

if [[ "${1:-}" != --check && "${1:-}" != --setup-only ]]; then
  [[ -d "$runtime" ]] || { print -u2 "Missing runtime directory: $runtime"; exit 1; }
  launch_lock="$runtime/.unios-launch.lock"
  if ! shlock -p "$$" -f "$launch_lock"; then
    [[ -f "$launch_lock" ]] || fail "Check write permissions on $runtime so UniOS can lock it."
    print 'Another UniOS launcher is already opening a window.'
    exit 0
  fi
  trap 'rm -f -- "$launch_lock"' EXIT
  if pid=$(browser_for_profile "$profile"); then
    osascript -l JavaScript -e 'function run(args) {
      ObjC.import("AppKit");
      const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(args[0]));
      if (!app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps)) throw Error("Cannot focus Chrome");
    }' "$pid" || fail 'Reopen the UniOS window in Chrome.'
    exit 0
  fi
  previous=
  [[ ! -f "$runtime/.unios-last-profile" ]] || IFS= read -r previous < "$runtime/.unios-last-profile"
  for candidate in "$previous" "$runtime/ios-local" "$runtime/ios-desktop" "$runtime/ios-first-boot" "$runtime/ios-six-cpu" "$runtime/ios-prepared-six" "$runtime/ios-interactive"; do
    [[ -n "$candidate" ]] || continue
    if browser_for_profile "$candidate" >/dev/null; then
      print -u2 "UniOS is open in $candidate. Suspend and close that window before opening $profile."
      exit 1
    fi
  done
fi
node_bin="${UNIOS_NODE:-$(command -v node || true)}"
if [[ -z "$node_bin" && -s "$HOME/.nvm/nvm.sh" ]]; then
  source "$HOME/.nvm/nvm.sh"
  node_bin=$(command -v node || true)
fi
sdk_path="$runtime/$sdk"
initrd_path="$runtime/base.cpio"
browser_app='Google Chrome'
if [[ "$profile_name" == ios-interactive && "${1:-}" != --setup-only ]]; then
  source experiments/boot-ui/local-tools.zsh
fi
[[ -x "$node_bin" ]] || fail 'Install Node.js 24 or set UNIOS_NODE to its executable.'

if [[ "$profile_name" == ios-prepared-six || "$profile_name" == ios-interactive ]]; then
  setup_only=false
  [[ "${1:-}" != --setup-only ]] || setup_only=true
  if [[ "$setup_only" == true || ( "$profile_name" == ios-prepared-six && ! -f "$runtime/$disk/disk.json" ) ]]; then
    if [[ "${1:-}" == --check ]]; then
      print -u2 'This installation needs first-boot setup. Run setup-ios.command.'
      exit 1
    fi
    if [[ ! -e "$runtime/$disk/disk.json" ]]; then
      for asset in full-nopauth-32bd1195/disk.json sdk-first-touch-e33fa0c/web.mjs base.cpio "$ikernel"; do
        if [[ ! -r "$runtime/$asset" ]]; then
          print -u2 "Missing setup input: $runtime/$asset"
          print -u2 'Prepare the local firmware and browser runtime first. See experiments/boot-ui/README.md.'
          exit 1
        fi
      done
      export CHROMIUM="${CHROMIUM:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
      [[ -x "$CHROMIUM" ]] || { print -u2 'Install Google Chrome or set CHROMIUM to its executable.'; exit 1; }
      if [[ -z "${PLAYWRIGHT_MODULE:-}" ]] && ! "$node_bin" -e 'require.resolve("playwright-core")' &>/dev/null; then
        command -v pnpm >/dev/null || { print -u2 'Install pnpm to set up the browser driver.'; exit 1; }
        pnpm install --frozen-lockfile --ignore-scripts
      fi
    fi
    if [[ "$setup_only" == true ]]; then
      exec "$node_bin" experiments/boot-ui/prepare-local.mjs "$runtime"
    fi
    print -u2 'Waiting for local iOS setup to finish before opening Chrome.'
    "$node_bin" experiments/boot-ui/prepare-local.mjs "$runtime" --wait
  fi
  if [[ -f "$runtime/$disk/preparation.json" ]]; then
    pin=$("$node_bin" -e '
      const {originDevice, buildId} = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
      if (!Number.isSafeInteger(originDevice) || originDevice < 0 || !/^[0-9a-f]{64}$/.test(buildId))
        throw new Error("Invalid local preparation record");
      console.log(originDevice, buildId);
    ' "$runtime/$disk/preparation.json" 2>/dev/null) || fail "Restore the preparation record in $runtime/$disk from your installation."
    read -r device preparation_build_id <<< "$pin"
    if [[ "$profile_name" == ios-prepared-six ]]; then build_id=$preparation_build_id; fi
  fi
  disk_id=$("$node_bin" --input-type=module -e '
    import { stat } from "node:fs/promises";
    import { diskIdentity, openChunkDisk } from "./experiments/launchd/chunk-disk.mjs";
    const [dir, device] = process.argv.slice(1);
    const disk = await openChunkDisk(dir);
    const magic = Buffer.alloc(2);
    await disk.read(magic, 0, 2, 1080);
    if (magic.readUInt16LE() !== 0xef53) process.exit(1);
    console.log(diskIdentity(await stat(dir), disk.size, Number(device)));
  ' "$runtime/$disk" "$device" 2>/dev/null) || fail "Restore disk.json and the ext4 chunks in $runtime/$disk from your prepared disk."
fi
if [[ "$profile_name" == ios-six-cpu || "$profile_name" == ios-prepared-six || "$profile_name" == ios-interactive ]]; then
  mkdir -p "$profile" 2>/dev/null || fail "Choose a writable Chrome profile directory with UNIOS_PROFILE."
else
  [[ -d "$profile/Default" ]] || { print -u2 "Missing private Chrome profile: $profile"; exit 1; }
fi

if [[ "$profile_name" == ios-interactive ]]; then
  prepare_sdk
  if [[ "${1:-}" != --check ]]; then prepare_chrome; fi
fi

read_config() { curl --noproxy '*' --max-time 2 -fsS "$origin/config" 2>/dev/null; }
if ! config=$(read_config); then
  DISK_ORIGIN_DEV="$device" RAM_MIB="$ram" PORT="$port" nohup "$node_bin" experiments/boot-ui/serve.mjs \
    "$sdk_path" artifacts/fp16-kernel.wasm.gz "$initrd_path" \
    "$ikernel_path" "$runtime/$disk" > "$profile/unios-assets.log" 2>&1 < /dev/null &
  for attempt in {1..50}; do
    if config=$(read_config); then break; fi
    sleep 0.2
  done
fi
if [[ -z "${config:-}" ]]; then
  print -u2 "No UniOS runtime answered at $origin. See $profile/unios-assets.log."
  exit 1
fi
"$node_bin" -e '
  const config = JSON.parse(process.argv[1]);
  if (config.memoryMiB !== Number(process.argv[2]) ||
    config.buildId !== process.argv[3] || config.diskId !== process.argv[4]) {
    process.exit(1);
  }
' "$config" "$ram" "$build_id" "$disk_id" 2>/dev/null || fail "Check the UniOS runtime and stop any other server on port $port before retrying."
if [[ "${1:-}" == --check ]]; then print "$url"; exit 0; fi
open -na "$browser_app" --args --user-data-dir="$profile" --disable-background-timer-throttling \
  --disable-renderer-backgrounding --app="$url" || fail 'Allow Chrome to open the UniOS window and retry.'
# Keep concurrent launches out until Chrome owns the requested profile.
for attempt in {1..100}; do
  if browser_for_profile "$profile" >/dev/null; then
    print -r -- "$profile" > "$runtime/.unios-last-profile"
    exit 0
  fi
  sleep 0.1
done
fail "Chrome did not open $profile within 10 seconds. Close Chrome and retry."
