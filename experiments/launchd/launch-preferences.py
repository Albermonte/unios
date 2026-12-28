"""Give apps on a prepared UniOS disk more time to draw their first screen."""
import os
import plistlib
import sys
import tempfile
from pathlib import Path

prefs = Path(sys.argv[1]) / 'private/var/mobile/Library/Preferences/com.apple.springboard.plist'
settings = plistlib.loads(prefs.read_bytes())
if 'FBLaunchWatchdogScale' not in settings:
    settings['FBLaunchWatchdogScale'] = 8
    info = prefs.stat()
    with tempfile.TemporaryDirectory(dir=prefs.parent) as directory:
        updated = Path(directory) / prefs.name
        updated.write_bytes(plistlib.dumps(settings, fmt=plistlib.FMT_BINARY, sort_keys=False))
        os.chown(updated, info.st_uid, info.st_gid)
        updated.chmod(info.st_mode)
        updated.replace(prefs)
