"""Install a browser sampler in a new copy of the e33fa0c worker SDK."""
import argparse
import json
from pathlib import Path
import runpy
import shutil

here = Path(__file__).resolve().parent
helpers = runpy.run_path(str(here.parent / 'guest-time/generate.py'))
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('sdk', type=Path)
parser.add_argument('output', type=Path)
args = parser.parse_args()
source = (here / 'browser-sampler.js').read_text()

web = (args.sdk / 'web.mjs').read_text()
# Clock-enabled SDKs put their time source before the marker inside the worker string.
marker = '/*unkernel-worker:web*/'
web = helpers['replace'](web, marker, marker + json.dumps('\n' + source + '\n', ensure_ascii=False)[1:-1])
web = helpers['replace'](web, 'spawnCpu:Hd,whyNoCpus:',
                         'spawnCpu:Hd,spawnSampler:spawnBrowserSampler,whyNoCpus:')
shutil.copytree(args.sdk, args.output)
(args.output / 'web.mjs').write_text(web)
