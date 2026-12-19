"""A violator's phone number, entered on a citation.

Stored per citation so a changed number (a destroyed SIM) leaves a history;
visible to administrators and to the officer who entered it, nobody else.
"""
from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from core.models import Alert, Camera, Citation, Officer, ViolationType


class ViolatorPhoneTests(TestCase):
    def setUp(self):
        User = get_user_model()
        self.ofc_user = User.objects.create_user(username="ofc", password="x", role="officer", display_name="Ofc")
        self.officer = Officer.objects.create(name="Ofc", user=self.ofc_user)
        self.admin = User.objects.create_user(username="adm", password="x", role="admin", display_name="Adm")
        self.dispatcher = User.objects.create_user(username="dsp", password="x", role="dispatcher", display_name="Dsp")
        self.vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#f59e0b", icon="cigarette")
        cam = Camera.objects.create(code="CAM-SMOKE-01", name="Hikvision")
        self.alert = Alert.objects.create(type=self.vt, camera=cam, confidence=0.8,
                                          timestamp=timezone.now(), status=Alert.Status.DISPATCHED)

    def _file(self, phone=None):
        c = APIClient()
        c.force_authenticate(self.ofc_user)
        body = {
            "alert": self.alert.pk, "officer": self.officer.pk,
            "first_name_entered": "Juan", "middle_name_entered": "", "last_name_entered": "Cruz",
            "suffix_entered": "", "barangay_of_violation": "TETUAN", "violator_barangay": "TETUAN",
            "violations": [self.vt.pk], "notes": "", "resolve_alert": False,
        }
        if phone is not None:
            body["violator_phone"] = phone
        return c.post("/api/citations/", body, format="json")

    def _read(self, user, pk):
        c = APIClient()
        c.force_authenticate(user)
        return c.get(f"/api/citations/{pk}/").json()

    def test_number_is_normalised_and_stored(self):
        r = self._file("0978 856 3636")
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Citation.objects.get(pk=r.json()["id"]).violator_phone, "+639788563636")

    def test_phone_is_optional(self):
        r = self._file()
        self.assertEqual(r.status_code, 201, r.content)
        self.assertEqual(Citation.objects.get(pk=r.json()["id"]).violator_phone, "")

    def test_a_bad_number_is_refused(self):
        r = self._file("12345")
        self.assertEqual(r.status_code, 400)
        self.assertIn("violator_phone", r.json())

    def test_who_can_read_it(self):
        pk = self._file("09788563636").json()["id"]
        self.assertEqual(self._read(self.admin, pk)["violator_phone"], "+639788563636")
        self.assertEqual(self._read(self.ofc_user, pk)["violator_phone"], "+639788563636")
        self.assertNotIn("violator_phone", self._read(self.dispatcher, pk))
