#!/bin/zsh
# Exercise the real asset server without a Mac desktop or any firmware.
set -eu
cd "${0:A:h}/../../.."
UNIOS_RUNTIME=$(mktemp -d)
export UNIOS_RUNTIME
export UNIOS_NODE=$(command -v node)
export UNIOS_PREPARED_PORT=18937
trap 'if [[ -f "$UNIOS_RUNTIME/pid" ]]; then kill "$(cat "$UNIOS_RUNTIME/pid")" 2>/dev/null || true; fi; rm -rf "$UNIOS_RUNTIME"' EXIT
launcher=experiments/boot-ui/open-prepared.command
if result=$("$launcher" --check 2>&1); then exit 1; fi
[[ "$result" == *24B156*full-nopauth-32bd1195* ]] || { print -u2 "$result"; exit 1; }

# Only the ext4 signature and geometry are needed for a range read.
disk=$UNIOS_RUNTIME/full-nopauth-32bd1195
mkdir "$disk"
node --input-type=module - "$disk" <<'JS'
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const dir = process.argv[2];
const block = Buffer.alloc(1048576);
block.writeUInt16LE(0xef53, 1080);
writeFileSync(dir + '/00000000.gz', gzipSync(block));
writeFileSync(dir + '/disk.json', JSON.stringify({ version: 1, chunkBytes: block.length, size: 36507222016 }));
JS
cat > "$UNIOS_RUNTIME/nohup" <<'SH'
#!/bin/sh
echo $$ > "$UNIOS_RUNTIME/pid"
exec "$@"
SH
chmod +x "$UNIOS_RUNTIME/nohup"
export PATH="$UNIOS_RUNTIME:$PATH"
url=$("$launcher" --check)
[[ "$url" == "http://127.0.0.1:$UNIOS_PREPARED_PORT/"* ]]
[[ $(curl -fsS -r 1080-1081 "${url%%\?*}root.ext4") == $'\x53\xef' ]]
[[ "$("$launcher" --check)" == "$url" ]]
