#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

if len(sys.argv) != 7:
    raise SystemExit('Usage: ios-selection.py PROFILE PROOF OCR OUTPUT BUILD TRANSLATION_BUILD')
profile, proof, ocr, output = map(Path, sys.argv[1:5])
build, translation_build = sys.argv[5:]
origin = os.environ.get('PRE_EMISSION_ORIGIN', 'http://127.0.0.1:18545')
disk = 'da12a9e0b8633560'
hot_only = os.environ.get('PRE_EMISSION_HOT_ONLY') == '1'
output.mkdir(exist_ok=hot_only)

def prepare(state):
    subprocess.run([
        os.environ.get('NODE24', 'node'),
        'experiments/latency/pre-emission/prepare-profile.mjs',
        state, str(profile), origin, build, disk,
    ], check=True)

def verify_site():
    with urllib.request.urlopen(origin + '/runtime.json', timeout=5) as response:
        runtime = json.load(response)
    if runtime.get('buildId') != build or runtime.get('translationBuildId') != translation_build:
        raise RuntimeError('private selection site integrity mismatch')
    if runtime.get('disk', {}).get('id') != disk:
        raise RuntimeError('hosted disk mismatch')
    return runtime

def run(label):
    runtime = verify_site()
    target = output / label
    env = {
        **os.environ,
        'CHROMIUM': os.environ.get('CHROMIUM', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        'START_SCREEN': 'home',
        'LAUNCH_RATE': '1',
        'WARM_ACTIONS': '4',
        'PANEL_OCR_DIR': str(ocr),
        'PANEL_URL': origin + '/?translationCache=1&cpus=6&panelScale=2&diagnostics=quiet',
    }
    log = output / (label + '.log')
    with log.open('x') as stream:
        result = subprocess.run([
            os.environ.get('NODE24', 'node'), 'experiments/latency/replay.mjs', str(profile), str(proof), str(target), '1',
        ], env=env, stdout=stream, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(f'{label} failed with {result.returncode}; see {log}')
    ready = json.loads((target / 'ready.json').read_text())
    if ready['config'].get('buildId') != build or ready['config'].get('translationBuildId') != translation_build:
        raise RuntimeError(f'{label} browser loaded stale runtime assets')
    print(json.dumps({'label': label, 'runtime': runtime, 'ready': ready}), flush=True)

if hot_only:
    prepare('hot')
    run('selection-hot')
else:
    prepare('fresh')
    run('selection-train')
    prepare('trained')
    prepare('hot')
    run('selection-hot')
