#!/bin/sh
# Sample Linux smaps for processes running this ikernel executable.
exe=$1
"$@" &
leader=$!
while kill -0 "$leader" 2>/dev/null; do
  set --
  for proc in /proc/[0-9]*; do
    [ "$proc/exe" -ef "$exe" ] && set -- "$@" "$proc/smaps"
  done
  if [ "$#" -gt 0 ]; then
    awk 'FNR==1 {seen++} /^[0-9a-f]+-[0-9a-f]+ / {cache=(index($NF,"/dyld_shared_cache_arm64e") != 0)}
         $1=="Rss:" {rss+=$2} $1=="Pss:" {pss+=$2}
         $1=="Private_Dirty:" && cache {dirty+=$2}
         END {if (pss && seen == ARGC-1) printf "smaps tasks=%d rss_kib=%d pss_kib=%d cache_private_dirty_kib=%d\n", ARGC-1,rss,pss,dirty}' "$@" >&2
  fi
  sleep 0.05
done
wait "$leader"
