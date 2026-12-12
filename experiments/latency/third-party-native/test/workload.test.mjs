import assert from 'node:assert/strict';
import test from 'node:test';
import { injectImporterControls } from '../panel-entry.mjs';
import { boardMetricsVisible, boardVisible, chooseSwipeDirections, expectedApp, iconLabel, installerReady,
  isPrivateChild, panelReferenceNames, playButtonVisible, selectExpectedApp, validPanelPin } from '../workload.mjs';

test('pins private paths, loopback origin, build ID and bundle identity', () => {
  assert.equal(isPrivateChild('/tmp/lab', '/tmp/lab/profile'), true);
  assert.equal(isPrivateChild('/tmp/lab', '/tmp/other'), false);
  const build = 'a'.repeat(64);
  assert.equal(validPanelPin('http://127.0.0.1:18575/?cpus=6', 'http://127.0.0.1:18575', build), true);
  assert.equal(validPanelPin('http://localhost:18575/', 'http://localhost:18575', build), false);
  assert.equal(validPanelPin('http://127.0.0.1:18575/?adaptiveClock=1', 'http://127.0.0.1:18575', build), false);
  assert.equal(validPanelPin('http://127.0.0.1:18575/', 'http://127.0.0.1:18575', 'build'), false);
  assert.deepEqual({ identifier: expectedApp.identifier, bundleName: expectedApp.bundleName, executable: expectedApp.executable }, {
    identifier: 'f3nghuang.NumberTileGame', bundleName: 'NumberTileGame.app', executable: 'NumberTileGame',
  });
});

test('pins stock and UIScene port builds separately', () => {
  assert.equal(selectExpectedApp('stock').executableSha256,
    'e2661e9513563d3577195be49ba5bbed305f0ca0ac89022b1a722226c3f1a396');
  assert.equal(selectExpectedApp('uiscene').executableSha256,
    'bfe9f9a98f1b1a5504a439b6347d44d9b1d96d3b328873814993b2839eba8ed3');
  assert.throws(() => selectExpectedApp('other'), /stock or uiscene/);
});

test('loads every template required by the shared panel observer', () => {
  assert.deepEqual(panelReferenceNames, ['home', 'settings', 'general']);
});

test('requires the stock inbox FIFO, its reader and LaunchServices before import', () => {
  const ready = [
    'fifo',
    'daemon idroid-installd 413',
    'fifo-open 413',
    'daemon lsd 427',
  ].join('\n');
  assert.equal(installerReady(ready), true);
  assert.equal(installerReady(ready.replace('fifo-open 413', '')), false);
  assert.equal(installerReady(ready.replace('daemon lsd 427', '')), false);
});

test('adds the stock importer entry once without changing the panel script', () => {
  const source = '<nav><button id="home">Home</button></nav><script type="module" src="/boot.mjs"></script>';
  const entry = injectImporterControls(source);
  assert.match(entry, /id="choose-app"/);
  assert.match(entry, /id="app-bundle" type="file" webkitdirectory hidden/);
  assert.match(entry, /id="app-result"/);
  assert.match(entry, /src="\/boot\.mjs"/);
  assert.equal(injectImporterControls(entry), entry);
});

test('recognizes the native launch and board labels', () => {
  assert.equal(playButtonVisible([{ text: 'Play Game', x: .5, y: .5 }]), true);
  assert.equal(playButtonVisible([{ text: 'Play' }, { text: 'Game' }]), false);
  assert.equal(boardVisible([
    { text: 'SCORE', x: .5, y: .22 },
    { text: '0', x: .5, y: .27 },
    { text: '2', x: .38, y: .45 },
    { text: '2', x: .62, y: .58 },
  ]), true);
  assert.equal(boardVisible([
    { text: 'SCORE: 0', x: .5, y: .22 },
    { text: '2', x: .38, y: .45 },
    { text: '4', x: .62, y: .58 },
  ]), true);
  assert.equal(boardVisible([{ text: 'SCORE' }, { text: '0' }, { text: '2' }]), false);
});

test('accepts a high-contrast central native board, not a white launch view', () => {
  assert.equal(boardMetricsVisible({ mean: .74, stddev: .17 }), true);
  assert.equal(boardMetricsVisible({ mean: .96, stddev: .08 }), false);
  assert.equal(boardMetricsVisible({ mean: .83, stddev: .05 }), false);
});

test('matches only the expected SpringBoard label', () => {
  assert.deepEqual(iconLabel([{ text: 'Settings' }, { text: 'NumberTileGame', x: .6, y: .7 }]),
    { text: 'NumberTileGame', x: .6, y: .7 });
  assert.deepEqual(iconLabel([{ text: 'NumberTile…', x: .4, y: .8 }]),
    { text: 'NumberTile…', x: .4, y: .8 });
  assert.equal(iconLabel([{ text: 'Nimiq Pay' }]), undefined);
});

test('tries opposite trusted swipes so a legal move can change the board', () => {
  assert.deepEqual(chooseSwipeDirections(), [
    { label: 'left', from: [.76, .52], to: [.24, .52] },
    { label: 'right', from: [.24, .52], to: [.76, .52] },
  ]);
});
