"""Exercise the production SSH release reader without invoking Docker."""

import io
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]


class ReleasePackagingTest(unittest.TestCase):
    def test_streaming_release_accepts_only_complete_regular_files(self):
        deploy = (ROOT / 'deploy/server/deploy-openpick').read_text()
        script = 'set -euo pipefail\nTEMP=$1\n' + deploy[deploy.index('FILES=('):deploy.index('bash -n "$TEMP/')]
        names = ['deploy/compose.yaml', 'image.tar', 'deploy/server/deploy-openpick',
                 'deploy/server/openpick-deploy-gate', 'deploy/server/openpick-deploy.sudoers',
                 'deploy/server/software.ljhboard.cn.conf']
        for case in ['ok', 'missing', 'duplicate', 'extra', 'link', 'truncated']:
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory:
                payload = io.BytesIO()
                with tarfile.open(fileobj=payload, mode='w:gz') as archive:
                    members = names[:-1] if case == 'missing' else names[:]
                    if case == 'duplicate':
                        members.append(names[0])
                    if case == 'extra':
                        members.append('../unexpected')
                    for name in members:
                        entry = tarfile.TarInfo(name)
                        if case == 'link' and name == 'image.tar':
                            entry.type = tarfile.SYMTYPE
                            entry.linkname = 'compose.yaml'
                        data = b'' if entry.issym() else b'x' * (200000 if name == 'image.tar' else 1)
                        entry.size = len(data)
                        archive.addfile(entry, io.BytesIO(data))
                bundle = payload.getvalue()
                result = subprocess.run(['bash', '-c', script, 'test', directory],
                                        input=bundle[:-4] if case == 'truncated' else bundle,
                                        capture_output=True)
                if case == 'ok':
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual((Path(directory) / 'image.tar').read_bytes(), b'x' * 200000)
                    self.assertFalse((Path(directory) / 'bundle.tar.gz').exists())
                else:
                    self.assertNotEqual(result.returncode, 0)


if __name__ == '__main__':
    unittest.main()
