"""The run trace must be small, bounded, and unable to hurt a run."""

import gzip
import os
import tempfile
import time
from pathlib import Path

from django.test import SimpleTestCase

from core.vision import run_trace


class RunTraceTests(SimpleTestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())

    def test_writes_events_then_gzips_on_close(self):
        trace = run_trace.RunTrace(self.dir, r"C:\x\abc_clip one.mkv")
        trace.event(1.234, "look", cand=3, garbage=["bag", 0.5])
        trace.close(stats={"checked": 1})
        files = list(self.dir.glob("*.jsonl*"))
        self.assertEqual(len(files), 1)
        self.assertTrue(files[0].name.endswith(".jsonl.gz"))
        events = list(run_trace.read(files[0]))
        self.assertEqual([e["k"] for e in events], ["look", "run_end"])
        self.assertEqual(events[0]["cand"], 3)

    def test_numpy_like_values_do_not_break_writing(self):
        class Fake:
            def item(self):
                return 7
        trace = run_trace.RunTrace(self.dir, "a.mkv")
        trace.event(0, "look", n=Fake(), s={1, 2})
        trace.close()
        events = list(run_trace.read(next(self.dir.glob("*.gz"))))
        self.assertEqual(events[0]["n"], 7)

    def test_prune_keeps_newest_by_count(self):
        for i in range(8):
            p = self.dir / f"2026010{i}-000000_x.jsonl.gz"
            p.write_bytes(b"x" * 10)
            os.utime(p, (1000 + i, 1000 + i))
        run_trace.prune(self.dir, keep=3, max_mb=100)
        left = sorted(p.name for p in self.dir.glob("*.jsonl.gz"))
        self.assertEqual(len(left), 3)
        self.assertIn("20260107-000000_x.jsonl.gz", left)

    def test_prune_enforces_total_size(self):
        for i in range(4):
            p = self.dir / f"t{i}.jsonl.gz"
            p.write_bytes(b"x" * (600 * 1024))
            os.utime(p, (1000 + i, 1000 + i))
        run_trace.prune(self.dir, keep=100, max_mb=1)
        total = sum(p.stat().st_size for p in self.dir.glob("*.jsonl.gz"))
        self.assertLessEqual(total, 1024 * 1024)

    def test_a_killed_runs_plain_file_is_compacted_later(self):
        stale = self.dir / "20260101-000000_dead.jsonl"
        stale.write_text('{"t":1,"k":"look"}\n')
        old = time.time() - 3600
        os.utime(stale, (old, old))
        run_trace.compact_stale(self.dir)
        self.assertFalse(stale.exists())
        self.assertTrue((self.dir / "20260101-000000_dead.jsonl.gz").exists())

    def test_a_live_runs_plain_file_is_left_alone(self):
        live = self.dir / "20260101-000000_live.jsonl"
        live.write_text('{"t":1,"k":"look"}\n')
        run_trace.compact_stale(self.dir)
        self.assertTrue(live.exists())

    def test_unwritable_directory_disables_quietly(self):
        blocker = self.dir / "file"
        blocker.write_text("not a directory")
        trace = run_trace.RunTrace(blocker / "sub", "a.mkv")
        self.assertFalse(trace.ok)
        trace.event(0, "look")            # must not raise
        trace.close()

    def test_snapshot_cadence(self):
        trace = run_trace.RunTrace(self.dir, "a.mkv", snapshot_every=5)
        due = [t for t in (0, 1, 4.9, 5.0, 7, 10.1) if trace.snapshot_due(t)]
        trace.close()
        self.assertEqual(due, [0, 5.0, 10.1])

    def test_truncated_gzip_still_yields_what_it_has(self):
        path = self.dir / "cut.jsonl.gz"
        with gzip.open(path, "wt") as fh:
            for i in range(200):
                fh.write('{"t":%d,"k":"look"}\n' % i)
        path.write_bytes(path.read_bytes()[:-8])        # chop the trailer
        self.assertGreater(len(list(run_trace.read(path))), 0)
