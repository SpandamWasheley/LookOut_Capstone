"""Smoking / drinking / holdup clips are finished AFTER the violator has gone.

The first save (at the alert) can only hold what already happened. A second one,
RAW_CLIP_POST_SECONDS later, holds the minute afterwards too, and overwrites it.
"""
import tempfile
from pathlib import Path
from unittest import mock

from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from core.management.commands._incidents import flush_clip_jobs
from core.management.commands.watch_smoking import Command as SmokingCommand
from core.models import Alert, Camera, SystemSettings, ViolationType
from core.vision import recognition


class FakeRecorder:
    def __init__(self):
        self.saved = []
        self.mark_offset = None

    def snapshot(self):
        return self            # the real one is a frozen copy; a fake has nothing to freeze

    def describe(self):
        return "fake"

    def save(self, path, mark_at=None):
        self.saved.append((Path(path).name, mark_at))
        self.mark_offset = 61.0
        return True


class PostRollTests(TransactionTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="Hikvision DS-2CD1047G2")
        vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#000", icon="x")
        self.alert = Alert.objects.create(
            type=vt, camera=cam, timestamp=timezone.now(), confidence=0.6, image_url="/media/violations/20261114_141015_smoking_Cigarette.jpg")
        cmd = SmokingCommand()
        cmd.dry_run = False
        cmd.violations_dir = Path(tmp.name)
        cmd.clip = FakeRecorder()
        cmd._raw_buffer = FakeRecorder()
        cmd._source_path = None                      # live
        cmd.stdout = mock.MagicMock()
        cmd.style = mock.MagicMock()
        self.cmd = cmd
        self.base = "20261114_141015_smoking_Cigarette"

    def test_nothing_is_rewritten_before_the_minute_after_has_played(self):
        self.cmd._postroll_arm(self.base, 100.0)
        self.cmd._postroll_drain(100.0 + recognition.RAW_CLIP_POST_SECONDS - 1)
        self.assertEqual(self.cmd.clip.saved, [])

    def test_both_clips_are_rewritten_once_it_has_and_the_row_points_at_them(self):
        self.cmd._postroll_arm(self.base, 100.0)
        self.cmd._postroll_drain(100.0 + recognition.RAW_CLIP_POST_SECONDS)
        flush_clip_jobs()
        self.assertEqual(self.cmd.clip.saved, [(f"{self.base}.mp4", 100.0)])
        self.assertEqual(self.cmd._raw_buffer.saved, [(f"{self.base}_raw.mp4", 100.0)])
        self.alert.refresh_from_db()
        self.assertTrue(self.alert.video_url.endswith(f"{self.base}.mp4"))
        self.assertTrue(self.alert.raw_video_url.endswith(f"{self.base}_raw.mp4"))
        self.assertEqual(self.alert.annotated_offset, 61.0)
        self.assertEqual(self.alert.clip_offset, 61.0)

    def test_a_refresh_pushes_the_save_out_instead_of_queueing_another(self):
        self.cmd._postroll_arm(self.base, 100.0)
        self.cmd._postroll_arm(self.base, 115.0)     # the 15 s refresh
        self.cmd._postroll_drain(100.0 + recognition.RAW_CLIP_POST_SECONDS)
        self.assertEqual(self.cmd.clip.saved, [])    # not yet: re-armed from 115
        self.cmd._postroll_drain(115.0 + recognition.RAW_CLIP_POST_SECONDS)
        flush_clip_jobs()
        self.assertEqual(len(self.cmd.clip.saved), 1)
        # ... and the marker still points at the FIRST moment, the detection.
        self.assertEqual(self.cmd.clip.saved[0][1], 100.0)

    def test_a_file_runs_raw_clip_is_left_alone(self):
        self.cmd._source_path = "clip.mp4"           # already cut with its post-roll
        self.cmd._postroll_arm(self.base, 100.0)
        self.cmd._postroll_drain(0.0, final=True)
        flush_clip_jobs()
        self.assertEqual(self.cmd._raw_buffer.saved, [])
        self.assertEqual(len(self.cmd.clip.saved), 1)

    def test_a_dry_run_writes_nothing(self):
        self.cmd.dry_run = True
        self.cmd._postroll_arm(self.base, 100.0)
        self.cmd._postroll_drain(0.0, final=True)
        self.assertEqual(self.cmd.clip.saved, [])


class MonitoringFirstTests(TestCase):
    """A live event opens on the watchlist and rises only after a few seconds."""

    def setUp(self):
        from core.vision import scoring
        self.scoring = scoring
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.cam = Camera.objects.create(code="CAM-SMOKE-01", name="Hikvision DS-2CD1047G2")
        self.vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#000", icon="x")
        cmd = SmokingCommand()
        cmd.dry_run = False
        cmd.camera = self.cam
        cmd.smoking_type = self.vt
        cmd.violations_dir = Path(tmp.name)
        cmd.clip = None
        cmd.ablate = set()
        cmd.stdout = mock.MagicMock()
        cmd.style = mock.MagicMock()
        cmd._save_clips = lambda base, frame, now: ("", "", None)
        self.cmd = cmd

    def _strong(self):
        # cigarette (40) + gesture (20) = 60: Possible on the very first frame.
        return self.scoring.Score("smoking", self.scoring.SMOKING_WEIGHTS, {"cigarette", "gesture"})

    def _sync(self, t):
        def create(level, with_clip):
            return Alert.objects.create(
                type=self.vt, camera=self.cam, timestamp=timezone.now(), confidence=0.6,
                level=level, image_url="/media/violations/x.jpg")
        return self.cmd._incident_sync(("smoke", 1), self._strong(), t, create=create,
                                       box=(0, 0, 10, 10))

    def test_a_strong_first_observation_opens_at_monitoring_then_rises(self):
        self.cmd.monitoring_first = 3.0
        self.assertEqual(self._strong().level, self.scoring.WARNING)   # would have opened here
        self._sync(100.0)
        self.assertEqual(Alert.objects.get().level, self.scoring.MONITORING)
        self._sync(101.0)
        self.assertEqual(Alert.objects.get().level, self.scoring.MONITORING)
        self._sync(103.5)
        row = Alert.objects.get()
        self.assertEqual(row.level, self.scoring.WARNING)
        self.assertEqual(row.peak_level, self.scoring.WARNING)
        self.assertEqual(Alert.objects.count(), 1)                     # ONE row, updated in place

    def test_file_runs_and_the_default_are_unchanged(self):
        self.cmd.monitoring_first = 0.0
        self._sync(100.0)
        self.assertEqual(Alert.objects.get().level, self.scoring.WARNING)

    def test_the_hold_is_off_for_a_file_run_and_on_for_a_live_one(self):
        cfg = SystemSettings.load()
        self.cmd._source_path = "clip.mp4"
        self.cmd.apply_spec_settings(cfg)
        self.assertEqual(self.cmd.monitoring_first, 0.0)
        self.cmd._source_path = None
        self.cmd.apply_spec_settings(cfg)
        self.assertEqual(self.cmd.monitoring_first, cfg.monitoring_min_seconds)


class BackgroundWriterTests(TransactionTestCase):
    """The detection thread must not wait for an encode."""

    def test_a_live_save_returns_at_once_and_the_row_gets_the_clip_later(self):
        import threading
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="x")
        vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#000", icon="x")
        base = "20261114_160000_smoking_Cigarette"
        alert = Alert.objects.create(type=vt, camera=cam, timestamp=timezone.now(), confidence=0.6,
                                     image_url=f"/media/violations/{base}.jpg")
        gate = threading.Event()

        class SlowRecorder(FakeRecorder):
            def add(self, frame, now):
                pass

            def save(self, path, mark_at=None):
                gate.wait(10)                      # an encode that takes "a while"
                return super().save(path, mark_at)

        cmd = SmokingCommand()
        cmd.dry_run = False
        cmd.violations_dir = Path(tmp.name)
        cmd.clip = SlowRecorder()
        cmd._raw_buffer = SlowRecorder()
        cmd._source_path = None
        cmd.stdout = mock.MagicMock()
        cmd.style = mock.MagicMock()

        urls = cmd._save_clips(base, object(), 100.0)       # returns while the encode is still blocked
        self.assertEqual(urls, ("", "", None))
        alert.refresh_from_db()
        self.assertEqual(alert.video_url, "")
        gate.set()
        flush_clip_jobs()
        alert.refresh_from_db()
        self.assertTrue(alert.video_url.endswith(f"{base}.mp4"))
        self.assertTrue(alert.raw_video_url.endswith(f"{base}_raw.mp4"))


class AlertCodeRaceTests(TestCase):
    def test_a_code_taken_by_another_process_is_skipped_not_fatal(self):
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="x")
        vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#000", icon="x")
        first = Alert.objects.create(type=vt, camera=cam, timestamp=timezone.now(), confidence=0.5)
        real = __import__("core.models", fromlist=["_next_code"])._next_code
        calls = {"n": 0}

        def stale(model, prefix, width=2, field="code"):
            calls["n"] += 1
            if calls["n"] == 1:
                return first.code                 # what a second process read a moment too early
            return real(model, prefix, width=width, field=field)

        with mock.patch("core.models._next_code", side_effect=stale):
            second = Alert.objects.create(type=vt, camera=cam, timestamp=timezone.now(), confidence=0.5)
        self.assertNotEqual(second.code, first.code)
