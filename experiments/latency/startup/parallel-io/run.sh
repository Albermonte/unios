#!/bin/sh
set -eu
case ${1:-} in
  A|B) export ARM=$1 ;;
  *) echo "Usage: sh run.sh A|B PRIVATE_REFERENCES" >&2; exit 1 ;;
esac
proof=${2:?pass a private reference directory}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
lab=$(mktemp -d /tmp/unios-boot-io.XXXXXXXX)
echo "Private run $lab"
mkdir "$lab/profile"
cp "$root/experiments/latency/replay.mjs" "$root/experiments/latency/observe.mjs" "$root/experiments/latency/discard-downloads.mjs" "$lab/"
patch -s -d "$lab" -p1 -i "$here/verify-home.patch"
site="$root/.build/site"
if [ "$ARM" = B ]; then
  cp -R "$site" "$lab/site"
  site="$lab/site"
  patch -s -d "$site" -p1 -i "$here/parallel-io.patch"
fi
if [ -z "${PLAYWRIGHT_MODULE:-}" ]; then
  PLAYWRIGHT_MODULE=$(cd "$root" && node --input-type=module -e 'console.log(import.meta.resolve("playwright-core"))')
  export PLAYWRIGHT_MODULE
fi
node "$root/experiments/latency/serve-hosted.mjs" "$site" "$root/.build/disk" "$root/.build/hosted-assets.json" 0 > "$lab/origin" &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
attempt=0
until grep -Eq '^http://127\.0\.0\.1:[0-9]+$' "$lab/origin"; do
  kill -0 "$server"
  attempt=$((attempt + 1))
  [ "$attempt" -le 100 ] || exit 1
  sleep 0.1
done
export PANEL_URL="$(cat "$lab/origin")/?suspend=1&sharedPanel=1&diagnostics=quiet&cpus=6&memory=2560&panelScale=2&syncLayers=1"
export LATENCY_TMP=/tmp START_SCREEN=home WARM_ACTIONS=4 LAUNCH_RATE=1
unset REPLAY_WORKLOAD SAVE_VM CHECKPOINT_AT AOT_PREPARATION
export DISCARD_FIRMWARE_DOWNLOADS=1
node "$lab/replay.mjs" "$lab/profile" "$proof" "$lab/output" 1
node "$root/experiments/latency/summarize.mjs" "$lab/output" "$ARM" 4 > "$lab/summary.json"
cat "$lab/output/startup.json"
