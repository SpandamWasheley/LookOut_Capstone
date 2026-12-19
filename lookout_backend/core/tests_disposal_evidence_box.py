"""Bag-check evidence belongs to the box it was read on, not to the candidate id."""

from django.test import SimpleTestCase

from core.vision import disposal


def _banked(box=(389, 397, 280, 237)):
    cand = disposal.Candidate(12, box, 0.0)
    cand.reset_evidence_if_reshaped()            # first look: records the box
    cand.peak_garbage = 0.81
    cand.garbage_looks = 3
    return cand


class EvidenceFollowsTheBoxTests(SimpleTestCase):
    def test_run_713_candidate_12_loses_its_evidence_when_the_blob_shrinks(self):
        cand = _banked()
        self.assertTrue(cand.has_garbage_evidence(0.0))
        cand.box = (405, 493, 120, 74)           # the 1:30 box
        self.assertTrue(cand.reset_evidence_if_reshaped())
        self.assertEqual(cand.peak_garbage, 0.0)
        self.assertEqual(cand.garbage_looks, 0)
        self.assertFalse(cand.has_garbage_evidence(0.0))

    def test_a_steady_box_keeps_its_evidence(self):
        cand = _banked()
        cand.box = (392, 399, 276, 240)          # a few pixels of jitter
        self.assertFalse(cand.reset_evidence_if_reshaped())
        self.assertTrue(cand.has_garbage_evidence(0.0))

    def test_a_reshaped_box_can_earn_evidence_of_its_own(self):
        cand = _banked()
        cand.box = (405, 493, 120, 74)
        cand.reset_evidence_if_reshaped()
        cand.peak_garbage = 0.45                 # a fresh, strong read on the new box
        self.assertTrue(cand.has_garbage_evidence(0.0))

    def test_slow_drift_cannot_walk_away_from_the_reference(self):
        cand = _banked((100, 100, 100, 100))
        reset = False
        for step in range(1, 30):                # grows 4 px a look, same top-left
            cand.box = (100, 100, 100 + 4 * step, 100 + 4 * step)
            reset = cand.reset_evidence_if_reshaped() or reset
        self.assertTrue(reset)
