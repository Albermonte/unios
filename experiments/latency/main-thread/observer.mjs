// Appended to the private timing build, where activeVM owns the guest.
let sampler, samplerFinished;

function samplePath(label) {
  if (!/^tap-\d+$/.test(label)) throw Error('Invalid measurement label');
  return '/tmp/' + label + '.tsv';
}

export async function beginMainThread(label) {
  const path = samplePath(label);
  const setup = await activeVM.exec('/bin/sh', ['-ec',
    'test -x /tmp/main-sampler || { cp /tools/mainSampler /tmp/main-sampler && chmod 700 /tmp/main-sampler; }']);
  if (setup.exitCode) throw Error(setup.stderr);
  sampler = await activeVM.spawn('/tmp/main-sampler', [path, 'Preferences', '15', '3200'], {pty:false});
  // The guest session reads its exit status only while a consumer drains output.
  samplerFinished = Promise.all([sampler.ended, new Response(sampler.stdout).text(), new Response(sampler.stderr).text()]);
  const ready = await activeVM.exec('/bin/sh', ['-ec',
    'for i in $(seq 1 50); do test -s "$1" && exit 0; sleep 0.02; done; exit 1', 'sh', path]);
  if (ready.exitCode) throw Error('No scheduler samples written');
}

export async function endMainThread(label) {
  const path = samplePath(label);
  const stopped = await activeVM.exec('/bin/sh', ['-c', 'kill -TERM "$1"', 'sh', String(sampler.pid)]);
  if (stopped.exitCode) throw Error(stopped.stderr);
  const [end, , stderr] = await samplerFinished;
  if (end.type !== 'exit' || end.code !== 0) throw Error('Sampler failed ' + JSON.stringify(end) + ' ' + stderr);
  const tsv = await activeVM.exec('/bin/cat', [path]);
  if (tsv.exitCode) throw Error(tsv.stderr);
  const profile = await activeVM.profile();
  if (!profile?.timeSampling) throw Error('Browser CPU sampler unavailable');
  return {tsv:tsv.stdout, samples:profile.mainThreadSamples, dropped:profile.totals.dropped};
}

export async function setTestMainNice(nice) {
  if (nice !== 0 && nice !== -5) throw Error('Unsupported trial priority');
  const result = await activeVM.exec('/bin/sh', ['-ec', `
    set -- $(pidof Preferences)
    test "$#" = 1
    pid=$1
    renice ${nice} -p "$pid" >&2
    awk '{print $1, $19}' "/proc/$pid/stat"
  `]);
  const [pid, effective] = result.stdout.trim().split(/\s+/).map(Number);
  if (result.exitCode || !pid || effective !== nice) throw Error('Priority readback failed ' + result.stderr);
  return {pid, nice:effective};
}
