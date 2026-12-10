// Usage: node survey.mjs CHUNK_DISK_DIR > survey.json
// Read-only. Reports which launch-without-foreground interfaces the firmware exports and
// which entitlement names the launch servers and SpringBoard mention.
import { openExt4 } from './ext4.mjs';
import { openCache, imageSymbols, segmentBytes } from './dyldcache.mjs';

const fs = await openExt4(process.argv[2]);
const cache = await openCache(fs);
const symbolPattern = /^_(SBSLaunchApplication|SBSCopyFrontmostApplication|SBSApplicationLaunch|FBSOpenApplicationOption|FBSOpenApplicationErrorDomain|FBSActivateForEventOption|RBSLaunch|LSApplicationWorkspace|kLSOpenApplication)/;
const objcPattern = /^_OBJC_CLASS_\$_(FBSSystemService|FBSOpenApplicationService|FBSOpenApplicationOptions|RBSLaunchRequest|RBSLaunchContext|SBSApplicationService|LSApplicationWorkspace)$/;
const strings = [
  'com.apple.springboard.launchapplications', 'com.apple.frontboard.launchapplications',
  'com.apple.runningboard.launchprocess', 'com.apple.springboard.opensensitiveurl',
  '__ActivateSuspended', 'ActivateSuspended', '__LaunchOrigin', '__PayloadOptions',
  'openApplication:options:withResult:', 'openApplication:withOptions:completion:',
  'openApplicationWithBundleID:', 'openApplicationWithBundleIdentifier:configuration:completionHandler:',
  'prewarm', 'Prewarm', 'ActivePrewarm', 'DYLD_PREWARM', 'ActivePrewarm',
];
const targets = [
  'SpringBoardServices', 'FrontBoardServices', 'FrontBoard.framework', 'SpringBoard.framework/SpringBoard',
  'RunningBoardServices', 'RunningBoard.framework', 'CoreServices.framework/CoreServices', 'UIKitCore',
];
const report = { cacheImages: cache.images.length, images: {}, springboardExecutable: {} };
for (const target of targets) {
  const image = cache.images.find(i => i.path.includes('/' + target.split('/')[0]) && i.path.endsWith(target.includes('/') ? target.split('/').slice(1).join('/') : target.replace('.framework', '')));
  if (!image) { report.images[target] = 'absent'; continue; }
  const { names, exported } = await imageSymbols(cache, image);
  const all = new Set([...names, ...exported]);
  const text = Buffer.concat([await segmentBytes(cache, image, '__TEXT')]);
  report.images[target] = {
    path: image.path,
    symbols: [...all].filter(n => symbolPattern.test(n) || objcPattern.test(n)).sort(),
    strings: strings.filter(s => text.includes(Buffer.from(s + '\0'))),
  };
}
const sbPath = '/root/System/Library/CoreServices/SpringBoard.app/SpringBoard';
const sb = await fs.readFile(await fs.lookup(sbPath));
report.springboardExecutable = { path: sbPath, bytes: sb.length, strings: strings.filter(s => sb.includes(Buffer.from(s + '\0'))) };
const prefs = '/root/Applications/Preferences.app/Info.plist';
try {
  const plist = await fs.readFile(await fs.lookup(prefs));
  report.preferencesInfoPlist = { bytes: plist.length, binary: plist.subarray(0, 8).toString('latin1') };
} catch (error) { report.preferencesInfoPlist = error.message; }
console.log(JSON.stringify(report, null, 1));
