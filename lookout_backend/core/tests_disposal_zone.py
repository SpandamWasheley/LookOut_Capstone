"""Improper disposal's watch area is the "disposal" entry of Camera.edges.

Parking's no-parking road lives in the same JSON under a "zone" entry. The two
are told apart by type (core/zones.py), so tracing or saving a road polygon
cannot confine disposal to the carriageway, and drawing a disposal area cannot
become a road.
"""
from io import StringIO
from unittest import mock

from django.test import TestCase

from core.management.commands.watch_disposal import Command
from core.models import Camera, SystemSettings

ROAD = {"road": {"type": "zone", "points": [[0, 0], [100, 0], [100, 50]]}}
BIN = {"disposal": {"type": "disposal", "points": [[10, 10], [50, 10], [50, 40]]}}


def _command(camera):
    cmd = Command()
    cmd.camera = camera
    cmd.stdout = StringIO()
    return cmd


class DisposalAreaSourceTests(TestCase):
    def test_disposal_entry_wins_over_the_road(self):
        cam = Camera(code="CAM-SMOKE-01", name="c", edges={**ROAD, **BIN},
                     edges_width=100, edges_height=50)
        self.assertEqual(_command(cam)._area_points_from_camera(),
                         [[[0.1, 0.2], [0.5, 0.2], [0.5, 0.8]]])

    def test_every_disposal_entry_is_read_in_order(self):
        # Both pavements of one street: two areas, neither the road.
        right = {"disposal_2": {"type": "disposal", "points": [[60, 10], [90, 10], [90, 40]]}}
        cam = Camera(code="CAM-SMOKE-01", name="c", edges={**ROAD, **right, **BIN},
                     edges_width=100, edges_height=50)
        self.assertEqual(_command(cam)._area_points_from_camera(), [
            [[0.1, 0.2], [0.5, 0.2], [0.5, 0.8]],
            [[0.6, 0.2], [0.9, 0.2], [0.9, 0.8]],
        ])

    def test_a_camera_with_only_a_road_falls_back_to_it(self):
        # Cameras drawn before the two were told apart keep working.
        cam = Camera(code="CAM-SMOKE-01", name="c", edges=ROAD,
                     edges_width=100, edges_height=50)
        self.assertEqual(_command(cam)._area_points_from_camera(),
                         [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]])

    def test_no_recorded_frame_size_means_whole_frame(self):
        cam = Camera(code="CAM-SMOKE-01", name="c", edges=BIN)
        cmd = _command(cam)
        self.assertIsNone(_command(cam)._area_points_from_camera())
        cmd._area_points_from_camera()
        self.assertIn("frame size", cmd.stdout.getvalue())

    def test_saving_via_the_serializer_round_trips(self):
        from core.serializers import CameraSerializer
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="c")
        ser = CameraSerializer(cam, data={
            "edges": BIN, "edges_width": 640, "edges_height": 480,
        }, partial=True)
        self.assertTrue(ser.is_valid(), ser.errors)
        ser.save()
        cam.refresh_from_db()
        self.assertEqual(cam.edges, BIN)


class ApplyDisposalZoneTests(TestCase):
    """A saved disposal area swaps only the disposal process."""

    def setUp(self):
        from core.monitor import LiveMonitor
        self.camera = Camera.objects.create(code="CAM-SMOKE-01", name="C",
                                            stream_url="rtsp://x")
        settings_row = SystemSettings.load()
        settings_row.disposal_enabled = True
        settings_row.save()
        self.m = LiveMonitor()
        self.merged = mock.Mock(pid=1)
        self.disposal = mock.Mock(pid=2)
        self.m._want = True
        self.m._procs = {"merged": self.merged, "disposal": self.disposal}

    def test_not_running_does_nothing(self):
        self.m._want = False
        self.assertEqual(self.m.apply_disposal_zone(self.camera), "not_running")

    def test_restarts_only_disposal(self):
        fresh = mock.Mock(pid=3)
        with mock.patch.object(self.m, "_spawn", return_value=(fresh, 99)) as spawn, \
                mock.patch.object(self.m, "_kill") as kill:
            self.assertEqual(self.m.apply_disposal_zone(self.camera), "restarting")
            self.m._swap_thread.join(5)
        spawn.assert_called_once_with("disposal", self.camera)
        kill.assert_called_once_with(self.disposal)
        self.assertIs(self.m._procs["merged"], self.merged)
        self.assertIs(self.m._procs["disposal"], fresh)

    def test_disabled_setting_retires_without_relaunching(self):
        row = SystemSettings.load()
        row.disposal_enabled = False
        row.save()
        with mock.patch.object(self.m, "_spawn") as spawn, \
                mock.patch.object(self.m, "_kill"):
            self.assertEqual(self.m.apply_disposal_zone(self.camera), "stopped")
            self.m._swap_thread.join(5)
        spawn.assert_not_called()
        self.assertNotIn("disposal", self.m._procs)


class LiveViewAreasTests(TestCase):
    """The processing view must show every disposal area, not just the first."""

    def test_set_area_takes_one_polygon_or_several(self):
        import tempfile
        from core.vision.debug_view import DebugPublisher
        with tempfile.TemporaryDirectory() as tmp:
            pub = DebugPublisher(tmp)
            pub.set_area([(0, 0), (10, 0), (10, 10)])
            self.assertEqual(pub._areas, [[[0, 0], [10, 0], [10, 10]]])
            self.assertEqual(pub._area, [[0, 0], [10, 0], [10, 10]])
            pub.set_area([[(0, 0), (10, 0), (10, 10)], [(20, 0), (30, 0), (30, 10)]])
            self.assertEqual(len(pub._areas), 2)
            self.assertEqual(pub._area, [[0, 0], [10, 0], [10, 10]])
            pub.set_area(None)
            self.assertIsNone(pub._areas)


class ZoneFileMultiPolygonTests(TestCase):
    """--zone files may carry several areas, read together like the camera's."""

    def _load(self, payload):
        import json, tempfile, os, types
        from core.management.commands import watch_disposal
        cmd = watch_disposal.Command()
        cmd.stdout = types.SimpleNamespace(write=lambda *a, **k: None)
        cmd.style = types.SimpleNamespace(WARNING=lambda m: m, SUCCESS=lambda m: m)
        fd, path = tempfile.mkstemp(suffix=".json"); os.close(fd)
        try:
            with open(path, "w") as fh:
                json.dump(payload, fh)
            return cmd._load_area({"zone": path})[0]
        finally:
            os.remove(path)

    def test_a_single_polygon_file_still_loads(self):
        area = self._load({"points": [[0, 0], [0.5, 0], [0.5, 0.5]]})
        self.assertIsNotNone(area)
        self.assertEqual(len(area.polygons), 1)

    def test_several_polygons_load_as_one_area(self):
        area = self._load({"points": [[0, 0], [0.4, 0], [0.4, 0.4]],
                           "polygons": [[[0, 0], [0.4, 0], [0.4, 0.4]],
                                        [[0.6, 0.6], [1, 0.6], [1, 1]]]})
        self.assertEqual(len(area.polygons), 2)


class DryRunWritesNothingTests(TestCase):
    """A dry run must not leave evidence files behind (it once wrote ~320 MB per alert)."""

    def test_create_alert_in_a_dry_run_writes_no_files_and_no_row(self):
        import tempfile
        import numpy as np
        from pathlib import Path
        from core.management.commands import watch_disposal as wd
        from core.models import Alert
        cmd = wd.Command()
        cmd.dry_run = True
        before = Alert.objects.count()
        with tempfile.TemporaryDirectory() as tmp:
            cmd.violations_dir = Path(tmp)
            out = cmd._create_alert(0.5, "shopping bag", np.zeros((20, 20, 3), np.uint8), "d",
                                    raw_frame=np.zeros((20, 20, 3), np.uint8))
            self.assertIsNone(out)
            self.assertEqual(list(Path(tmp).iterdir()), [])
        self.assertEqual(Alert.objects.count(), before)
