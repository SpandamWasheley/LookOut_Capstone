"""A clip's drawn area is remembered by file name + byte size (core.models.ZonePreset)."""
import os
import tempfile

from django.test import TestCase

from core.models import ZonePreset
from core.views import _saved_zone_for

EDGES = {"road": {"type": "zone", "points": [[0, 0], [100, 0], [100, 100]]}}


class SavedZoneTests(TestCase):
    def setUp(self):
        fd, self.path = tempfile.mkstemp(suffix=".mkv")
        os.write(fd, b"x" * 1234)
        os.close(fd)
        self.addCleanup(os.remove, self.path)
        ZonePreset.objects.create(source_filename="2.mkv", source_size=1234,
                                  edges=EDGES, edges_width=2560, edges_height=1440)

    def test_same_name_and_size_brings_the_area_back(self):
        zone = _saved_zone_for("2.mkv", self.path)
        self.assertEqual(zone, {"edges": EDGES, "width": 2560, "height": 1440})

    def test_same_name_different_size_is_a_different_clip(self):
        with open(self.path, "ab") as f:
            f.write(b"y")
        self.assertIsNone(_saved_zone_for("2.mkv", self.path))

    def test_same_size_different_name_is_a_different_clip(self):
        self.assertIsNone(_saved_zone_for("3.mkv", self.path))

    def test_a_missing_file_gives_nothing_rather_than_an_error(self):
        self.assertIsNone(_saved_zone_for("2.mkv", self.path + ".gone"))
