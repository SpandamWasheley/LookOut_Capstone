"""A row taken over by a DIFFERENT object must not keep the first object's clips."""

import pathlib
import shutil
import tempfile
import types
from unittest import mock

from django.test import TestCase
from django.utils import timezone

from core.models import Alert, Camera, ViolationType
from core.vision import disposal, scoring


class TakeoverEvidenceTests(TestCase):
    def setUp(self):
        from core.management.commands import watch_disposal
        self.wd = watch_disposal
        cmd = watch_disposal.Command()
        cmd.violations_dir = pathlib.Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, cmd.violations_dir, True)
        cmd.stdout = types.SimpleNamespace(write=lambda *a, **k: None)
        cmd.style = types.SimpleNamespace(SUCCESS=lambda m: m, WARNING=lambda m: m)
        cmd.dry_run = False
        cmd.clip = None
        cmd.pending = None
        cmd.trace = None
        cmd._trace_codes = {}
        cmd._source_path = "clip.mkv"
        cmd._video_pos_sec = 520.0
        cmd._row_clip = {}
        self.cmd = cmd
        self.old_raw = cmd.violations_dir / "old_raw.mp4"
        self.old_raw.write_bytes(b"x")
        self.alert = Alert.objects.create(
            type=ViolationType.objects.get_or_create(code="disposal", defaults={"label": "d"})[0],
            camera=Camera.objects.get_or_create(code="CAM-DISPOSAL-TEST", defaults={"name": "t"})[0],
            level=scoring.MONITORING, peak_level=scoring.MONITORING, confidence=0.1,
            timestamp=timezone.now(), raw_video_url="/media/violations/old_raw.mp4")
        # filed by candidate 11, whose raw clip stopped at footage second 159
        cmd._row_clip[self.alert.pk] = {"cand": 11, "end": 159.0}

    def cand(self, cid, first):
        c = disposal.Candidate(cid, (100, 100, 40, 40), first)
        c.alert_pk = self.alert.pk
        return c

    def run_takeover(self, cand):
        det = types.SimpleNamespace(scale=1.0)
        with mock.patch.object(self.wd.recognition, "cut_raw_clip", return_value=True) as cut, \
                mock.patch.object(self.cmd, "_save_suspect", return_value=("", "")):
            out = self.cmd._takeover_evidence(cand, None, "shopping bag", det, None)
        return out, cut

    def test_a_later_object_gets_its_own_clip_anchored_to_its_drop(self):
        (fields, stale), cut = self.run_takeover(self.cand(44, first=505.0))
        start = cut.call_args[0][1]
        self.assertAlmostEqual(start, 505.0 - self.wd.RAW_CLIP_PRE_DROP_SECONDS)
        self.assertIn("raw_video_url", fields)
        self.assertEqual(fields["footage_offset"], 520.0)
        self.assertEqual(stale, ["/media/violations/old_raw.mp4"])
        self.assertEqual(self.cmd._row_clip[self.alert.pk]["cand"], 44)

    def test_the_same_candidate_raised_after_its_clip_ended_is_rebuilt(self):
        """ALT-1157: the new pile landed on a blob filed minutes earlier, so
        stage 1 kept the old id. Identity cannot be the test."""
        (fields, _), cut = self.run_takeover(self.cand(11, first=352.0))
        self.assertIn("raw_video_url", fields)
        self.assertAlmostEqual(cut.call_args[0][1], 520.0 - self.wd.TAKEOVER_LOOKBACK_SECONDS)

    def test_a_rise_inside_the_old_clip_keeps_it(self):
        self.cmd._row_clip[self.alert.pk]["end"] = 600.0
        (fields, stale), cut = self.run_takeover(self.cand(11, first=505.0))
        self.assertEqual((fields, stale), ({}, []))
        cut.assert_not_called()

    def test_live_runs_and_dry_runs_are_untouched(self):
        self.cmd._source_path = None
        (fields, _), _ = self.run_takeover(self.cand(44, first=505.0))
        self.assertEqual(fields, {})
        self.cmd._source_path = "clip.mkv"
        self.cmd.dry_run = True
        (fields, _), _ = self.run_takeover(self.cand(44, first=505.0))
        self.assertEqual(fields, {})

    def test_replaced_files_are_deleted_but_a_shared_one_is_kept(self):
        self.cmd._discard_media(self.alert.pk, ["/media/violations/old_raw.mp4"])
        self.assertFalse(self.old_raw.exists())
        shared = self.cmd.violations_dir / "shared.mp4"
        shared.write_bytes(b"x")
        Alert.objects.create(
            type=self.alert.type, camera=self.alert.camera, level=scoring.MONITORING,
            peak_level=scoring.MONITORING, confidence=0.1,
            timestamp=timezone.now(), raw_video_url="/media/violations/shared.mp4")
        self.cmd._discard_media(self.alert.pk, ["/media/violations/shared.mp4"])
        self.assertTrue(shared.exists())
