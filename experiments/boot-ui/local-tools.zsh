tools="$runtime/.unios-tools"
mkdir -p "$tools" || fail "Check write permissions on $runtime."

download() {
  local label=$1 url=$2 digest=$3 file=$4 http_code
  if [[ ! -s "$file" || $(shasum -a 256 < "$file") != "$digest "* ]]; then
    print -u2 "Downloading $label…"
    http_code=$(curl -fL -C - -w '%{http_code}' -o "$file" "$url") || [[ "$http_code" == 416 ]] ||
      fail "Check your connection and rerun to resume the $label download."
    if [[ "$http_code" == 416 ]]; then
      curl -fL -o "$file" "$url" || fail "Check your connection and rerun to download $label."
    fi
    if [[ $(shasum -a 256 < "$file") != "$digest "* ]]; then
      rm -f "$file"
      fail "The $label checksum failed. Rerun to download a fresh copy."
    fi
  fi
}

case "$(uname -m)" in
  arm64)
    arch=arm64
    node_sha=bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057
    chrome_sha=5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743 ;;
  x86_64)
    arch=x64
    node_sha=1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097
    chrome_sha=01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd ;;
  *) fail 'Use an Apple silicon or Intel Mac to open UniOS.' ;;
esac

node_ready() {
  [[ -x "$node_bin" ]] && "$node_bin" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' 2>/dev/null
}

if ! node_ready; then
  [[ -z "${UNIOS_NODE:-}" ]] || fail 'Set UNIOS_NODE to a working Node.js 24 executable.'
  [[ "$(uname -s)" == Darwin ]] || fail 'Install Node.js 24 to check the disk outside macOS.'
  release=node-v24.21.0-darwin-$arch
  node_bin="$tools/$release/bin/node"
  if [[ ! -x "$node_bin" ]]; then
    archive="$tools/$release.tar.gz"
    download Node.js "https://nodejs.org/dist/v24.21.0/$release.tar.gz" "$node_sha" "$archive"
    mkdir -p "$tools/stage" && tar -xzf "$archive" -C "$tools/stage" "$release/bin/node" &&
      mv "$tools/stage/$release" "$tools/" || fail "Free space in $tools and rerun to unpack Node.js."
    rm -f "$archive"
  fi
  node_ready || fail 'Install Node.js 24 for this Mac and set UNIOS_NODE to its executable.'
fi

prepare_chrome() {
  local binary=${CHROMIUM:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
  if [[ -z "${CHROMIUM:-}" && ! -x "$binary" ]]; then
    local version=159.0.8154.112
    local folder=chrome-mac-$arch
    local archive="$tools/$folder-$version.zip"
    binary="$tools/$folder-$version/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
    if [[ ! -x "$binary" ]]; then
      download 'Chrome for Testing' "https://storage.googleapis.com/chrome-for-testing-public/$version/mac-$arch/$folder.zip" "$chrome_sha" "$archive"
      unzip -qo "$archive" -d "$tools/stage" && mv "$tools/stage/$folder" "$tools/$folder-$version" ||
        fail "Free space in $tools and rerun to unpack Chrome."
      rm -f "$archive"
    fi
  fi
  [[ -x "$binary" && "$binary" == *.app/Contents/MacOS/* ]] || fail 'Set CHROMIUM to the Chrome executable inside its Mac app.'
  browser_app=${binary:h:h:h}
}

prepare_sdk() {
  if [[ ! -f "$sdk_path/web.mjs" || ! -f "$initrd_path" ]]; then
    local site="$tools/e33fa0c"
    if [[ ! -d "$site" ]]; then
      unzip -qo artifacts/unios-cloudflare.zip '.build/site/sdk/*' '.build/site/base.cpio' -d "$tools/stage" &&
        mv "$tools/stage/.build/site" "$site" || fail 'Restore artifacts/unios-cloudflare.zip and check the available disk space.'
    fi
    sdk_path="$site/sdk"
    initrd_path="$site/base.cpio"
  fi
}
