import plistlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class LaunchPreferencesTest(unittest.TestCase):
    def test_prepared_disk(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as directory:
            prefs = Path(directory) / 'private/var/mobile/Library/Preferences'
            prefs.mkdir(parents=True)
            file = prefs / 'com.apple.springboard.plist'
            original = {'Example': {'items': [1, False, b'data']}}
            file.write_bytes(plistlib.dumps(original, fmt=plistlib.FMT_BINARY))
            file.chmod(0o640)
            command = [sys.executable, Path(__file__).with_name('launch-preferences.py'), directory]
            subprocess.run(command, check=True)
            self.assertEqual(file.stat().st_mode & 0o777, 0o640)
            self.assertEqual(plistlib.loads(file.read_bytes()), {**original, 'FBLaunchWatchdogScale': 8})

            custom = plistlib.dumps({'FBLaunchWatchdogScale': 2})
            file.write_bytes(custom)
            subprocess.run(command, check=True)
            self.assertEqual(file.read_bytes(), custom)
