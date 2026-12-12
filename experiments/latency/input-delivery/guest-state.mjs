// SPDX-License-Identifier: GPL-3.0-or-later
// Appended only to the private checkpoint diagnostic.
export async function inspectInputQueues() {
  const script = String.raw`
    set -- $(pidof Preferences)
    test "$#" -eq 1
    app=$1
    set -- $(pidof backboardd)
    test "$#" -eq 1
    host=$1
    echo "processes $app $host"
    awk 'FNR==NR {
      if ($6 ~ /\/\.ikernel-shm\/mem-[0-9]+$/ && $2 ~ /s$/ && $3 == "00000000") host[$4 ":" $5]=1
      next
    }
    $6 ~ /\/\.ikernel-shm\/mem-[0-9]+$/ && $2 ~ /s$/ && $3 == "00000000" && host[$4 ":" $5] {
      if (!seen[$6]++) print $6
    }' "/proc/$host/maps" "/proc/$app/maps" |
    while read -r file; do
      test -r "$file" || continue
      set -- $(od -An -N12 -tu4 "$file")
      test "$#" -eq 3 || continue
      if test "$1" -gt 256 && test "$1" -le 1048576 && test "$2" -le "$1" && test "$3" -le "$1"; then
        echo "candidate $file $1 $2 $3"
      fi
    done
    for task in /proc/"$app"/task/*; do
      printf 'thread %s ' "$task"
      tr '\n' ' ' < "$task/comm"
      if test -r "$task/wchan"; then cat "$task/wchan"; else printf unavailable; fi
      echo
    done
  `;
  return activeVM.exec('/bin/sh', ['-ec', script], { timeout: 30000 });
}

export async function dumpPreferencesThreads() {
  // The pinned ikernel reserves Linux SIGPWR for a nonfatal guest thread dump.
  return activeVM.exec('/bin/sh', ['-ec', 'set -- $(pidof Preferences); test "$#" -eq 1; kill -30 "$1"']);
}
