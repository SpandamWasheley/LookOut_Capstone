"""Alerts raised while Ollama was off get their AI context afterwards, and the
FAR 2x2 switch reaches the detector's command line."""
import tempfile
from pathlib import Path
from unittest import mock

import numpy as np
import cv2
from django.test import TestCase, override_settings
from django.utils import timezone

from core import ai_backfill
from core.models import Alert, Camera, SystemSettings, ViolationType
from core.monitor import LiveMonitor
from core.vision import ai_checker

VALID_REPLY = {}


class BackfillTests(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        override = override_settings(MEDIA_ROOT=tmp.name)
        override.enable()
        self.addCleanup(override.disable)
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="Hikvision DS-2CD1047G2")
        vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#000", icon="x")
        self.alert = Alert.objects.create(
            type=vt, camera=cam, timestamp=timezone.now(), confidence=0.6,
            ai={"state": "deferred", "kind": "smoking", "system_note": "n",
                "trigger_level": "warning", "frame_files": ["/media/violations/ai/alert1/ai_00.jpg"]})
        d = Path(tmp.name) / "violations" / "ai" / f"alert{self.alert.pk}"
        d.mkdir(parents=True)
        ok, buf = cv2.imencode(".jpg", np.zeros((64, 64, 3), np.uint8))
        (d / "ai_00.jpg").write_bytes(buf.tobytes())

    def _ok_result(self):
        r = ai_checker.CheckResult("smoking", reply={"x": 1}, model="m", seconds=1.0, frames=1)
        return r

    def test_a_deferred_alert_is_checked_once_ollama_is_back(self):
        with mock.patch.object(ai_checker.OllamaClient, "available", return_value=(True, "ok")), \
                mock.patch.object(ai_checker, "check", return_value=self._ok_result()) as chk:
            done = ai_backfill.backfill_once()
        self.assertEqual(done, 1)
        self.assertEqual(len(chk.call_args.args[3]), 1)            # the saved frame was sent
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.ai["state"], "done")
        self.assertTrue(self.alert.ai["backfilled"])

    def test_nothing_happens_while_ollama_is_still_off(self):
        with mock.patch.object(ai_checker.OllamaClient, "available", return_value=(False, "down")), \
                mock.patch.object(ai_checker, "check") as chk:
            self.assertEqual(ai_backfill.backfill_once(), 0)
        chk.assert_not_called()
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.ai["state"], "deferred")
        self.assertNotIn("attempts", self.alert.ai)

    def test_it_gives_up_after_three_failed_attempts(self):
        bad = ai_checker.CheckResult("smoking", error="reply was not valid JSON")
        with mock.patch.object(ai_checker.OllamaClient, "available", return_value=(True, "ok")), \
                mock.patch.object(ai_checker, "check", return_value=bad):
            for _ in range(3):
                ai_backfill.backfill_once()
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.ai["state"], "unavailable")

    def test_switching_the_checker_off_stops_the_backfill(self):
        cfg = SystemSettings.load()
        cfg.vlm_enabled = False
        cfg.save()
        with mock.patch.object(ai_checker, "check") as chk:
            self.assertEqual(ai_backfill.backfill_once(), 0)
        chk.assert_not_called()

    def test_a_check_with_no_client_keeps_the_frames_and_defers(self):
        from core.management.commands._incidents import store_ai_result
        r = ai_checker.CheckResult("smoking", error="off", frame_files=["a.jpg"])
        r.deferred = True
        store_ai_result(self.alert.pk, r, "warning")
        self.alert.refresh_from_db()
        self.assertEqual(self.alert.ai["state"], "deferred")
        self.assertEqual(self.alert.ai["kind"], "smoking")
        self.assertEqual(self.alert.ai["frame_files"], ["a.jpg"])


class FarSwitchTests(TestCase):
    def _launched_args(self, far):
        cfg = SystemSettings.load()
        cfg.far_mode = far
        cfg.disposal_enabled = False
        cfg.save()
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="x", stream_url="rtsp://h/1")
        mon = LiveMonitor()
        seen = {}

        def fake_spawn(name, camera, args=None, ldir=None, env=None):
            seen[name] = args
            return mock.MagicMock(), 1

        with mock.patch.object(mon, "_spawn", side_effect=fake_spawn):
            mon._launch(cam)
        return seen["merged"]

    def test_far_on_is_the_default_command_line(self):
        self.assertNotIn("--fast", self._launched_args(True))

    def test_far_off_launches_the_detector_in_fast_mode(self):
        self.assertIn("--fast", self._launched_args(False))
