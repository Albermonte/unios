#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

if len(sys.argv) != 8:
    raise SystemExit('Usage: ios-serial.py PROFILE_CONTROL PROFILE_FEATURE PROOF OCR OUTPUT BUILD TRANSLATION_BUILD')
control, feature, proof, ocr, output = map(Path, sys.argv[1:6])
build, translation_build = sys.argv[6:]
origin = os.environ.get('PRE_EMISSION_ORIGIN', 'http://127.0.0.1:18544')
expected = {'buildId': build, 'translationBuildId': translation_build}
output.mkdir()

def verify_profile(profile, state):
    subprocess.run([
        os.environ.get('NODE24', 'node'),
        'experiments/latency/pre-emission/prepare-profile.mjs',
        state, str(profile), origin, build, 'da12a9e0b8633560',
    ], check=True)

def verify_site():
    with urllib.request.urlopen(origin + '/runtime.json', timeout=5) as response:
        runtime = json.load(response)
    for key, value in expected.items():
        if runtime.get(key) != value:
            raise RuntimeError(f'{key} mismatch: {runtime.get(key)} != {value}')
    if runtime.get('disk', {}).get('id') != 'da12a9e0b8633560':
        raise RuntimeError('hosted disk mismatch')
    return runtime

def run(label, profile, mode):
    runtime = verify_site()
    target = output / label
    env = {
        **os.environ,
        'CHROMIUM': os.environ.get('CHROMIUM', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        'START_SCREEN': 'home',
        'LAUNCH_RATE': '1',
        'WARM_ACTIONS': '4',
        'PANEL_OCR_DIR': str(ocr),
        'PANEL_URL': origin + f'/?translationCache={mode}&cpus=6&panelScale=2&diagnostics=quiet',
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

# Train first, then compare a separate disabled-cache control with a new Chrome
# process on the trained feature profile. All guest clocks stay at 1x.
verify_profile(feature, 'fresh')
verify_profile(control, 'fresh')
run('feature-train', feature, '1')
verify_profile(feature, 'trained')
verify_profile(feature, 'hot')
run('control', control, 'measure')
run('feature-hot', feature, '1')
