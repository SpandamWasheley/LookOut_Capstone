"""The "Settings" option (Run Detection, Ctrl+0): run what Settings has switched on.

The plan is read from the switches when the run STARTS, so these pin both the
pure decision (`_settings_plan`) and what is actually spawned, with Popen
stubbed like tests_everything_run.py does.
"""

from pathlib import Path
from unittest import mock

from django.conf import settings
from django.test import SimpleTestCase, TestCase
from rest_framework.test import APIClient

from core.models import DetectionJob, SystemSettings, User
from core.views import (DETECTION_COMMANDS, DETECTION_COMPANIONS, EDGE_CAPABLE,
                        EDGE_REQUIRED, _settings_plan)


def cfg(smoking=True, drinking=True, thief=True, parking=True, disposal=True):
    return mock.Mock(smoking_enabled=smoking, drinking_enabled=drinking,
                     thief_enabled=thief, parking_enabled=parking,
                     disposal_enabled=disposal)


class SettingsPlanTests(SimpleTestCase):
    def test_everything_on_is_the_all_five_run(self):
        command, args, companions = _settings_plan(cfg())
        self.assertEqual(command, "watch_merged_all")
        self.assertEqual(args, ["--only", "smoking,drinking,thief,parking"])
        self.assertEqual(companions, ("watch_disposal",))

    def test_only_parking_and_waste_on(self):
        """The case the operator described: smoking, drinking and knife off."""
        command, args, companions = _settings_plan(
            cfg(smoking=False, drinking=False, thief=False))
        self.assertEqual(command, "watch_parking")
        self.assertEqual(args, [])
        self.assertEqual(companions, ("watch_disposal",))

    def test_knife_waste_and_parking_off_leaves_smoking_and_drinking(self):
        command, args, companions = _settings_plan(
            cfg(thief=False, parking=False, disposal=False))
        self.assertEqual(command, "watch_merged")
        self.assertEqual(args, ["--only", "smoking,drinking"])
        self.assertEqual(companions, ())

    def test_waste_alone_is_its_own_primary(self):
        command, args, companions = _settings_plan(
            cfg(smoking=False, drinking=False, thief=False, parking=False))
        self.assertEqual((command, args, companions), ("watch_disposal", [], ()))

    def test_parking_alone(self):
        self.assertEqual(
            _settings_plan(cfg(smoking=False, drinking=False, thief=False, disposal=False)),
            ("watch_parking", [], ()))

    def test_a_detector_that_is_off_is_not_in_the_only_list(self):
        _c, args, _x = _settings_plan(cfg(drinking=False))
        self.assertNotIn("drinking", args[1])

    def test_everything_off_is_no_plan(self):
        self.assertIsNone(_settings_plan(
            cfg(smoking=False, drinking=False, thief=False, parking=False, disposal=False)))


class SettingsRegistrationTests(SimpleTestCase):
    def test_registered_and_may_use_an_area(self):
        self.assertIn("settings", DETECTION_COMMANDS)
        self.assertIn("settings", EDGE_CAPABLE)
        self.assertNotIn("settings", EDGE_REQUIRED)

    def test_its_companions_are_decided_per_run_not_registered(self):
        """A fixed entry here would attach waste even when Settings has it off."""
        self.assertNotIn("settings", DETECTION_COMPANIONS)

    def test_the_dashboard_offers_it_as_the_tenth_option(self):
        source = (Path(settings.BASE_DIR).parent / "lookout" / "src"
                  / "constants" / "detectionTypes.js").read_text(encoding="utf-8")
        self.assertIn('key: "settings"', source)
        # Ctrl+1-9 take the first nine, Ctrl+0 the tenth.
        self.assertEqual(source.count("{ key: "), 10)
        self.assertLess(source.index('key: "everything"'), source.index('key: "settings"'))


class SettingsLaunchTests(TestCase):
    def setUp(self):
        admin = User.objects.create_user(
            username="adm", password="x", role="admin", display_name="Admin")
        self.c = APIClient()
        self.c.force_authenticate(admin)

    def _set(self, **switches):
        row = SystemSettings.load()
        for name, on in switches.items():
            setattr(row, f"{name}_enabled", on)
        row.save()

    def _start(self, **extra):
        from django.core.files.uploadedfile import SimpleUploadedFile
        spawned = []

        class FakeProc:
            def __init__(self, pid):
                self.pid = pid

            def wait(self):
                return 0

        def fake_popen(argv, **kw):
            spawned.append(argv)
            return FakeProc(5000 + len(spawned))

        clip = SimpleUploadedFile("clip.mp4", b"\x00" * 64, content_type="video/mp4")
        with mock.patch("subprocess.Popen", side_effect=fake_popen), \
                mock.patch("threading.Thread"), \
                mock.patch("cv2.VideoCapture") as cap:
            cap.return_value.isOpened.return_value = True
            res = self.c.post("/api/detection-jobs/",
                              {"violation_type": "settings", "file": clip, **extra})
        return res, spawned

    def test_only_parking_and_waste_spawn_when_the_rest_are_off(self):
        self._set(smoking=False, drinking=False, thief=False, parking=True, disposal=True)
        res, spawned = self._start()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual([a[2] for a in spawned], ["watch_parking", "watch_disposal"])

    def test_smoking_and_drinking_only(self):
        self._set(smoking=True, drinking=True, thief=False, parking=False, disposal=False)
        res, spawned = self._start()
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual([a[2] for a in spawned], ["watch_merged"])
        argv = spawned[0]
        self.assertEqual(argv[argv.index("--only") + 1], "smoking,drinking")

    def test_everything_on_matches_the_all_five_run(self):
        self._set(smoking=True, drinking=True, thief=True, parking=True, disposal=True)
        res, spawned = self._start()
        self.assertEqual([a[2] for a in spawned], ["watch_merged_all", "watch_disposal"])
        self.assertIn("--companion", spawned[1])

    def test_everything_off_is_refused_with_a_reason(self):
        self._set(smoking=False, drinking=False, thief=False, parking=False, disposal=False)
        res, spawned = self._start()
        self.assertEqual(res.status_code, 400)
        self.assertIn("switched off", res.json()["detail"])
        self.assertEqual(spawned, [])

    def test_the_job_is_labelled_settings_and_records_the_companion(self):
        self._set(smoking=True, drinking=False, thief=False, parking=False, disposal=True)
        self._start()
        job = DetectionJob.objects.get(violation_type="settings")
        self.assertEqual(len(job.extra_pids), 1)

    def test_it_follows_the_switches_at_the_moment_of_the_run(self):
        self._set(smoking=True, drinking=False, thief=False, parking=False, disposal=False)
        _r, first = self._start()
        self._set(drinking=True)
        _r, second = self._start()
        self.assertEqual(first[0][first[0].index("--only") + 1], "smoking")
        self.assertEqual(second[-1][second[-1].index("--only") + 1], "smoking,drinking")
