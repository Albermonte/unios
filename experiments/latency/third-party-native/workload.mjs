import { isAbsolute, relative, sep } from 'node:path';

export const expectedApp = Object.freeze({
  identifier: 'f3nghuang.NumberTileGame',
  bundleName: 'NumberTileGame.app',
  executable: 'NumberTileGame',
  executableSha256: 'e2661e9513563d3577195be49ba5bbed305f0ca0ac89022b1a722226c3f1a396',
  infoSha256: '012365b5669be00f74a0d70b3a194fb41b58d2707c2daf4a5e6555bca4ff548a',
});

export const expectedAppVariants = Object.freeze({
  stock: expectedApp,
  uiscene: Object.freeze({
    ...expectedApp,
    executableSha256: 'bfe9f9a98f1b1a5504a439b6347d44d9b1d96d3b328873814993b2839eba8ed3',
    infoSha256: 'a6750c5122082334aff71a6a0ba2663ce060c58ee2b9e6893e13a27b8875b034',
  }),
});

export function selectExpectedApp(variant) {
  const expected = expectedAppVariants[variant];
  if (!expected) throw new Error('GUEST_APP_VARIANT must be stock or uiscene');
  return expected;
}

export const panelReferenceNames = Object.freeze(['home', 'settings', 'general']);

export function isPrivateChild(root, candidate) {
  const rel = relative(root, candidate);
  return Boolean(rel && rel.split(sep)[0] !== '..' && !isAbsolute(rel));
}

export function validPanelPin(url, expectedOrigin, expectedBuildId) {
  if (!url || !expectedOrigin || !/^[0-9a-f]{64}$/.test(expectedBuildId)) return false;
  const panel = new URL(url);
  return panel.hostname === '127.0.0.1' && panel.origin === expectedOrigin && !panel.searchParams.has('adaptiveClock');
}

export function installerReady(report) {
  return /^fifo$/m.test(report) && /^daemon idroid-installd \d+$/m.test(report) &&
    /^fifo-open \d+$/m.test(report) && /^daemon lsd \d+$/m.test(report);
}

export function playButtonVisible(words) {
  return words.some(word => /^play\s+game$/i.test(word.text));
}

export function boardVisible(words) {
  const score = words.find(word => /^score(?::\s*\d+)?$/i.test(word.text));
  if (!score) return false;
  const tiles = words.filter(word => {
    if (!/^\d+$/.test(word.text) || !(word.y > score.y)) return false;
    const value = Number(word.text);
    return value >= 2 && (value & (value - 1)) === 0;
  });
  return tiles.length >= 2;
}

export function boardMetricsVisible({ mean, stddev }) {
  return Number.isFinite(mean) && Number.isFinite(stddev) && mean < .9 && stddev > .1;
}

export function iconLabel(words) {
  return words.find(word => /^number\s*tile/i.test(word.text));
}

export function chooseSwipeDirections() {
  return [
    { label: 'left', from: [.76, .52], to: [.24, .52] },
    { label: 'right', from: [.24, .52], to: [.76, .52] },
  ];
}
