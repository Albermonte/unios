export async function queueAppBundle(vm, root, files) {
  const tree = Object.create(null);
  let bundleName;
  for (const file of files) {
    const parts = file.webkitRelativePath.split('/');
    const first = parts.shift();
    if (!first?.endsWith('.app') || (bundleName && first !== bundleName) || !parts.length ||
        [first, ...parts].some(p => !p || p === '.' || p === '..' || /[\\\x00-\x1f]/.test(p))) {
      throw new Error('Choose a single unpacked iPhone .app folder.');
    }
    bundleName = first;
    const name = parts.pop();
    let dir = tree;
    for (const part of parts) {
      dir = dir[part] ??= Object.create(null);
      if (dir instanceof Uint8Array) throw new Error('Conflicting app file paths');
    }
    if (Object.hasOwn(dir, name)) throw new Error('Duplicate app file path');
    dir[name] = new Uint8Array(await file.arrayBuffer());
  }
  if (!(tree['Info.plist'] instanceof Uint8Array)) throw new Error('The app bundle is missing Info.plist.');
  const ticket = crypto.randomUUID();
  const path = '/tmp/unios-app-' + ticket;
  const mount = await vm.mount(path, { [bundleName]: tree }, { readOnly: true });
  try {
    const result = await vm.exec('/bin/sh', ['-ec', `
      inbox="$1/private/var/mobile/Media/iDroidInbox"
      test -x "$1/usr/libexec/idroid-installd" && test -d "$inbox" || { echo 'Guest app installer unavailable' >&2; exit 1; }
      part="$inbox/$2.part"
      mkdir "$part"
      trap 'rm -rf "$part"' EXIT
      mkdir "$part/Payload"
      cp -R "$3/." "$part/Payload/"
      mv "$part" "$inbox/$2"
      if ! test -p "$inbox/.wake"; then
        echo missing
      elif timeout 3 sh -c 'printf x > "$1"' wake "$inbox/.wake"; then
        echo sent
      else
        echo failed
      fi
    `, 'install', root, ticket, path], { timeout: 120000 });
    if (result.exitCode !== 0) throw new Error(result.stderr.trim() || 'Could not queue the app');
    return { ticket, wake: result.stdout.trim() };
  } finally { await mount.unmount(); }
}

export async function inspectAppBundle(vm, root, { ticket, identifier, bundleName, executable }) {
  if (!/^[\da-f-]{36}$/.test(ticket) || !/^[\w.-]+$/.test(identifier) ||
      !/^[\w.-]+\.app$/.test(bundleName) || !/^[\w.-]+$/.test(executable)) {
    throw new Error('Invalid app inspection parameters');
  }
  const result = await vm.exec('/bin/sh', ['-ec', `
    root=$1 ticket=$2 identifier=$3 bundle=$4 executable=$5
    mobile="$root/private/var/mobile"
    inbox="$mobile/Media/iDroidInbox"
    if test -d "$inbox/$ticket"; then echo pending; fi
    if test -d "$inbox/$ticket/Payload/$bundle"; then echo payload; fi
    for path in "$root"/private/var/containers/Bundle/Application/*/"$bundle" "$mobile"/Containers/Bundle/Application/*/"$bundle"; do
      test -f "$path/$executable" && grep -aFq "$identifier" "$path/Info.plist" || continue
      echo placed
      if ! test -d "$inbox/$ticket"; then
        sha256sum "$path/$executable" | awk '{ print "installed", $1 }'
      fi
      mapped=$(readlink -f "$path/$executable")
      inode=$(stat -c '%i' "$mapped")
      for pid in $(pidof "$executable"); do
        # iDroid loads Mach-O segments into the ikernel process without Linux execve.
        if awk -v file="$mapped" -v inode="$inode" '
          $2 ~ /^..x/ && $5 == inode && $6 == file { found=1 }
          END { exit !found }
        ' "/proc/$pid/maps" 2>/dev/null; then
          echo "process $pid"
        fi
      done
    done
    for file in DesiredIconState.plist IconState.plist; do
      if grep -aFq "$identifier" "$mobile/Library/SpringBoard/$file" 2>/dev/null; then echo icon-state; break; fi
    done
  `, 'inspect-app', root, ticket, identifier, bundleName, executable], { timeout: 30000 });
  if (result.exitCode !== 0 || result.signal) throw new Error('Guest app inspection failed');
  const records = result.stdout.trim().split('\n');
  return {
    pending: records.includes('pending'),
    payload: records.includes('payload'),
    placed: records.includes('placed'),
    digests: records.filter(line => line.startsWith('installed ')).map(line => line.slice(10)),
    processes: records.filter(line => line.startsWith('process ')).map(line => Number(line.slice(8))),
    iconState: records.includes('icon-state'),
  };
}

export async function inspectAppInstaller(vm, root, dump) {
  const result = await vm.exec('/bin/sh', ['-ec', `
    root=$1
    fifo="$root/private/var/mobile/Media/iDroidInbox/.wake"
    if test -p "$fifo"; then echo fifo; fi
    cache="$root/System/Library/xpc/launchd.plist"
    if grep -aFq '/System/Library/LaunchDaemons/dev.idroid.installd.plist' "$cache"; then echo cached-job; fi
    processTable=$(ps -o pid,comm)
    for name in idroid-installd lsd installd containermanage; do
      # BusyBox pidof checks argv for 15-character comm names. iDroid keeps the Linux argv.
      for pid in $(printf '%s\n' "$processTable" | awk -v name="$name" '$2 == name {print $1}'); do
        echo "daemon $name $pid"
        awk '{sub(/^.*\\) /, ""); print "daemon-stat", $1, $12, $13, $18}' "/proc/$pid/stat" 2>/dev/null || true
        if test "$name" = idroid-installd; then
          for fd in /proc/"$pid"/fd/*; do
            if test "$fd" -ef "$fifo"; then echo "fifo-open $pid"; break; fi
          done
        fi
        if test "$name" = lsd; then
          for fd in /proc/"$pid"/fd/*; do
            file=$(readlink "$fd") || continue
            case "$file" in
              "$root"/*.csstore*|"$root"/*/lsd/*|"$root"/*LaunchServices*.sqlite*)
                if stat=$(stat -Lc '%s %Y' "$fd" 2>/dev/null); then
                  echo "store $stat $file"
                fi
                ;;
            esac
          done
        fi
        awk '{
          path=FILENAME; sub(/stat$/, "", path)
          tid=$1; sub(/^.*\\) /, "")
          wait="unavailable"
          if ((getline line < (path "wchan")) > 0) wait=line
          close(path "wchan")
          print "thread", tid, $1, $12, $13, wait
        }' /proc/"$pid"/task/*/stat 2>/dev/null || true
        if test "$2" = dump; then
          # ikernel reserves SIGPWR for a nonfatal syscall and thread dump.
          if kill -30 "$pid"; then echo "dump-requested $name $pid"; fi
        fi
      done
    done
  `, 'inspect-installer', root, dump ? 'dump' : 'sample'], { timeout: 30000 });
  if (result.exitCode !== 0 || result.signal) throw new Error('Guest installer inspection failed');
  return result.stdout.trim();
}
