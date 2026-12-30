"""Run with python tests/writer_test.py [path/to/pwsh]."""
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from urllib.request import Request, urlopen

SHELL = sys.argv[1] if len(sys.argv) > 1 else 'pwsh'
WRITER = Path(__file__).resolve().parents[1] / 'tools/stats-writer.ps1'


class ReportTest(unittest.TestCase):
    def test_stale_instances_and_reset(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = root / WRITER.name
            script.write_bytes(WRITER.read_bytes())
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            proc = subprocess.Popen([SHELL, '-NoProfile', '-File', str(script),
                                     '-Root', directory, '-Port', str(port)])
            base = f'http://127.0.0.1:{port}'
            try:
                for attempt in range(100):
                    try:
                        with urlopen(base + '/ping', timeout=3) as response:
                            self.assertTrue(json.load(response)['ok'])
                        break
                    except OSError:
                        if proc.poll() is not None or attempt == 99:
                            raise
                        time.sleep(.05)

                def send(route='/report', **values):
                    data = dict(date='2026-01-05', updatedAt=1767600000000, **values)
                    req = Request(base + route, data=json.dumps(data).encode())
                    with urlopen(req, timeout=4) as response:
                        return json.load(response)['state']

                report = root / 'stats/2026-01-05.md'
                self.assertEqual(send(hits=1234, playMs=9000), 'written')
                # Simulate installing the overlay over an existing browser profile.
                flag = root / 'stats/reset.flag'
                flag.write_bytes(b'')
                self.assertEqual(send(hits=1234, playMs=9000, resetToken='r1234'), 'written')
                original = report.read_bytes()
                for stale in [{}, dict(sessionMs=1000), dict(hits=12, playMs=10000),
                              dict(hits=1234, playMs=5000)]:
                    send(**stale)
                    self.assertEqual(report.read_bytes(), original)
                self.assertEqual(send(hits=1235, playMs=10000), 'written')
                peak = dict(hits=1235, playMs=10000, maxNps=23, longestMs=6000,
                            bestPp=154.25, ppCount=2, finished=2)
                self.assertEqual(send(**peak), 'written')
                for hits in (1236, 1999):
                    newer = dict(peak, hits=hits, maxNps=15, longestMs=1000, bestPp=100)
                    self.assertEqual(send(**newer), 'written')
                    text = report.read_text(encoding='utf-8-sig')
                    for value in [f'TOTAL HITS | {hits:,} |', 'NPS MAX | 23 |',
                                  'LONGEST STREAK | 00:00:06 |', '最高单局 PP | 154.25 |']:
                        self.assertIn(value, text)
                self.assertEqual(send(**dict(newer, ppCount=1)), 'stale')
                self.assertEqual(send(**peak), 'stale')
                flag.write_text('r12345')
                self.assertEqual(send('/reset'), 'zeroed')
                self.assertEqual(send(hits=1236), 'stale')
                self.assertEqual(send(hits=1, resetToken='r12345'), 'written')
                self.assertIn('TOTAL HITS | 1 |', report.read_text(encoding='utf-8-sig'))
            finally:
                proc.terminate()
                proc.wait(timeout=5)


if __name__ == '__main__':
    unittest.main(argv=sys.argv[:1])
