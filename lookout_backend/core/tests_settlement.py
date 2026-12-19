import io
import shutil
import tempfile
from unittest import mock

from django.test import TestCase
from PIL import Image
from rest_framework.test import APIClient

from core import settlement
from core.models import Citation, Officer, User, Violator, ViolationType


def _png(name="receipt.png"):
    buf = io.BytesIO()
    Image.new("RGB", (40, 30), "white").save(buf, "PNG")
    buf.seek(0)
    buf.name = name
    return buf


class SettlementTests(TestCase):
    def setUp(self):
        # Receipts are private files; keep the tests' out of the real folder.
        self.tmp = tempfile.mkdtemp()
        patcher = mock.patch.object(settlement, "PROOFS_ROOT", self.tmp)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(shutil.rmtree, self.tmp, True)

        self.admin = User.objects.create_user(username="adm", password="x", role="admin", display_name="Adm")
        self.disp = User.objects.create_user(username="dsp", password="x", role="dispatcher", display_name="Dsp")
        ou = User.objects.create_user(username="ofc", password="x", role="officer", display_name="Ofc")
        self.officer = Officer.objects.create(name="Ofc", user=ou)
        v = Violator.objects.create(first_name="A", last_name="B", normalized_name="a b")
        self.c = Citation.objects.create(
            violator=v, first_name_entered="A", last_name_entered="B", officer=self.officer,
            violator_barangay="TETUAN", created_by=ou)
        vt = ViolationType.objects.create(code="smoking", label="Smoking", color="#f59e0b", icon="cigarette")
        self.c.violations.add(vt)
        self.client = APIClient()

    def as_(self, user):
        self.client.force_authenticate(user)
        return self.client

    def full_body(self, **over):
        body = {"ticket_id": "T-100", "amount": "500", "or_number": "OR-1", "evidence_image": _png("e.png")}
        body.update(over)
        return {k: v for k, v in body.items() if v is not None}

    def settle(self, user=None, **over):
        return self.as_(user or self.admin).post(
            f"/api/citations/{self.c.id}/settle/", self.full_body(**over), format="multipart")

    def test_defaults_open(self):
        self.assertEqual(self.c.settlement_status, "open")
        self.assertIsNone(self.c.ticket_id)

    def test_only_admin_settles(self):
        self.assertEqual(self.settle(self.disp).status_code, 403)

    def test_required_fields(self):
        for missing in ("ticket_id", "amount", "or_number", "evidence_image"):
            r = self.settle(**{missing: None})
            self.assertEqual(r.status_code, 400, missing)
            self.assertIn(missing, r.json())
        self.assertEqual(self.settle(amount="0").status_code, 400)
        self.assertEqual(self.settle(amount="abc").status_code, 400)

    def test_settles_as_both_with_optionals_empty(self):
        r = self.settle()
        self.assertEqual(r.status_code, 200, r.content)
        s = r.json()["settlement"]
        self.assertEqual(s["method"], "both")
        self.assertIsNone(s["hours"])
        self.assertIsNone(s["area_cleaned"])
        self.assertTrue(s["has_evidence"])
        self.assertFalse(s["has_proof"])
        self.assertEqual(r.json()["ticket_id"], "T-100")

    def test_hours_must_be_a_whole_number_when_given(self):
        self.assertEqual(self.settle(hours="2.5").status_code, 400)
        self.assertEqual(self.settle(hours="0").status_code, 400)
        r = self.settle(hours="8", area_cleaned="Purok 3 plaza")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["settlement"]["hours"], 8.0)
        self.assertEqual(r.json()["settlement"]["area_cleaned"], "Purok 3 plaza")

    def test_prefilled_ticket_is_used_when_none_sent(self):
        self.c.ticket_id = "T-777"
        self.c.save()
        self.assertEqual(self.settle(ticket_id=None).json()["ticket_id"], "T-777")

    def test_settle_reopen_keeps_history_and_files(self):
        c = self.as_(self.admin)
        r = self.settle(proof=_png())
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(c.get(f"/api/citations/{self.c.id}/proof/").status_code, 200)
        self.assertEqual(c.get(f"/api/citations/{self.c.id}/proof/?kind=evidence").status_code, 200)
        self.assertEqual(self.settle().status_code, 409)
        self.assertEqual(c.post(f"/api/citations/{self.c.id}/reopen/", {}).status_code, 400)
        r = c.post(f"/api/citations/{self.c.id}/reopen/", {"reason": "wrong person"})
        self.assertEqual(r.json()["settlement_status"], "open")
        events = r.json()["settlement"]["events"]
        self.assertEqual([e["action"] for e in events], ["settled", "reopened"])
        ev = events[0]["id"]
        self.assertEqual(c.get(f"/api/citations/{self.c.id}/proof/?kind=evidence&event={ev}").status_code, 200)
        self.assertEqual(c.get(f"/api/citations/{self.c.id}/proof/?kind=evidence").status_code, 404)

    def test_non_image_evidence_refused(self):
        bad = io.BytesIO(b"not an image")
        bad.name = "x.png"
        self.assertEqual(self.settle(evidence_image=bad).status_code, 400)

    def test_details_hidden_from_non_admin_and_files_forbidden(self):
        self.settle()
        r = self.as_(self.disp).get(f"/api/citations/{self.c.id}/")
        self.assertEqual(r.json()["settlement"], {"status": "settled"})
        self.assertNotIn("attachments", r.json())
        self.assertEqual(self.as_(self.disp).get(f"/api/citations/{self.c.id}/proof/?kind=evidence").status_code, 403)

    def test_violator_open_count(self):
        rows = self.as_(self.admin).get("/api/violators/").json()
        rows = rows.get("results", rows)
        self.assertEqual((rows[0]["open_count"], rows[0]["citation_count"]), (1, 1))
        self.settle()
        rows = self.as_(self.admin).get("/api/violators/").json()
        rows = rows.get("results", rows)
        self.assertEqual(rows[0]["open_count"], 0)

    def test_settled_citation_cannot_be_edited_by_its_officer(self):
        self.settle()
        r = self.as_(self.officer.user).patch(f"/api/citations/{self.c.id}/", {"notes": "edit"}, format="json")
        self.assertIn(r.status_code, (403, 404))


class TicketNumberTests(SettlementTests):
    """The ticket number is typed from the paper ticket: never generated, unique ignoring case and spacing."""

    def other(self, **kw):
        v = Violator.objects.create(first_name="C", last_name="D", normalized_name="c d")
        return Citation.objects.create(
            violator=v, first_name_entered="C", last_name_entered="D", officer=self.officer,
            violator_barangay="TETUAN", created_by=self.officer.user, **kw)

    def patch(self, citation, value):
        return self.as_(self.officer.user).patch(
            f"/api/citations/{citation.id}/", {"ticket_id": value}, format="json")

    def test_never_generated(self):
        self.assertIsNone(Citation.objects.get(pk=self.c.pk).ticket_id)

    def test_spaces_are_trimmed_and_collapsed(self):
        r = self.patch(self.c, "  AB   123 ")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["ticket_id"], "AB 123")

    def test_blank_means_no_ticket_and_many_may_be_blank(self):
        self.other()
        self.assertEqual(self.patch(self.c, "   ").json()["ticket_id"], None)

    def test_duplicate_ignoring_case_and_spaces_is_refused(self):
        self.other(ticket_id="AB 123")
        r = self.patch(self.c, "ab   123")
        self.assertEqual(r.status_code, 400)
        self.assertIn("That ticket number is already used.", str(r.json()))

    def test_same_record_may_resave_its_own_number(self):
        self.assertEqual(self.patch(self.c, "X-1").status_code, 200)
        self.assertEqual(self.patch(self.c, "x-1").status_code, 200)

    def test_settle_refuses_a_duplicate_ticket(self):
        self.other(ticket_id="DUP-1")
        r = self.settle(ticket_id="dup-1")
        self.assertEqual(r.status_code, 400)
        self.assertIn("ticket_id", r.json())

    def test_officer_can_attach_a_ticket_photo_admin_reads_it(self):
        r = self.as_(self.officer.user).post(
            f"/api/citations/{self.c.id}/ticket-photo/", {"photo": _png("t.png")}, format="multipart")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(self.as_(self.admin).get(f"/api/citations/{self.c.id}/proof/?kind=ticket").status_code, 200)
        self.assertEqual(self.as_(self.officer.user).get(f"/api/citations/{self.c.id}/proof/?kind=ticket").status_code, 403)
        self.assertTrue(self.as_(self.admin).get(f"/api/citations/{self.c.id}/").json()["attachments"]["ticket_photo"])

    def test_report_attach_view_remove(self):
        c = self.as_(self.admin)
        pdf = io.BytesIO(b"%PDF-1.4 fake")
        pdf.name = "report.pdf"
        r = c.post(f"/api/citations/{self.c.id}/report/", {"report": pdf}, format="multipart")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["attachments"]["report"]["name"], "report.pdf")
        self.assertEqual(c.get(f"/api/citations/{self.c.id}/proof/?kind=report").status_code, 200)
        import zipfile
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("word/document.xml", "<w:document/>")
        buf.seek(0)
        buf.name = "report.docx"
        r = c.post(f"/api/citations/{self.c.id}/report/", {"report": buf}, format="multipart")
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()["attachments"]["report"]["name"], "report.docx")
        got = c.get(f"/api/citations/{self.c.id}/proof/?kind=report")
        self.assertIn("wordprocessingml", got["Content-Type"])
        notdocx = io.BytesIO()
        with zipfile.ZipFile(notdocx, "w") as z:
            z.writestr("hello.txt", "hi")
        notdocx.seek(0)
        notdocx.name = "fake.docx"
        self.assertEqual(c.post(f"/api/citations/{self.c.id}/report/", {"report": notdocx}, format="multipart").status_code, 400)
        bad = io.BytesIO(b"hello")
        bad.name = "x.txt"
        self.assertEqual(c.post(f"/api/citations/{self.c.id}/report/", {"report": bad}, format="multipart").status_code, 400)
        r = c.delete(f"/api/citations/{self.c.id}/report/")
        self.assertIsNone(r.json()["attachments"]["report"])
        self.assertEqual(self.as_(self.disp).post(f"/api/citations/{self.c.id}/report/", {"report": pdf}, format="multipart").status_code, 403)
