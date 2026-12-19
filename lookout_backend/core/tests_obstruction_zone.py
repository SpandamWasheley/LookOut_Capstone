"""The single-polygon zone, and the tracker-identity problem underneath it.

The rule is "inside the polygon for N seconds", and on a busy street the hard
part is not the geometry — it is that the tracker does not keep one id on a
parked car. A passing vehicle occludes it for a frame and it comes back as
somebody new. If the banked seconds do not follow it, the timer restarts every
time traffic goes by and a five-minute threshold can never be reached on the
exact road the rule exists for.
"""
from django.test import SimpleTestCase

from core.vision.obstruction_zone import ObstructionZone, VehicleState

SHAPE = (360, 640, 3)
# The lower half of the frame.
ZONE = [[0.05, 0.45], [0.95, 0.45], [0.98, 0.98], [0.02, 0.98]]

PARKED = (200, 200, 320, 300)        # stationary, ground point inside the zone
ABOVE = (200, 20, 320, 120)          # ground point above the zone


def passing(x):
    """A vehicle driving past along the same ground line."""
    return (x, 205, x + 120, 300)


def zone(alert_score=60):
    return ObstructionZone(ZONE, alert_score=alert_score, moving_weight=0.25)


def park(z, tid=5, seconds=40.0, start=0.0, box=PARKED, step=0.5):
    """Hold one stationary vehicle in the zone; returns the clock after it."""
    t = start
    while t < start + seconds:
        z.update([(tid, box, "car", 0.9)], t, SHAPE)
        t += step
    return t


class AccrualTests(SimpleTestCase):
    def test_a_stationary_vehicle_in_the_zone_accrues_seconds(self):
        z = zone()
        park(z, seconds=10)
        self.assertGreater(z.states[5].score, 8)
        self.assertTrue(z.states[5].inside)
        self.assertTrue(z.states[5].stationary)

    def test_a_vehicle_outside_the_zone_is_not_watched_at_all(self):
        # The polygon decides WHAT IS WATCHED. A vehicle that has never had its
        # wheels inside gets no state, so it cannot accrue and never reaches
        # the live view — traffic on the road behind a marked kerb used to
        # appear there as tracked subjects sitting at zero.
        z = zone()
        park(z, seconds=20, box=ABOVE)
        self.assertEqual(z.states, {})

    def test_a_vehicle_that_was_inside_keeps_its_state_when_it_leaves(self):
        # The banked seconds have to survive a frame where the detector nudges
        # the box over the line, so leaving decays rather than discards.
        z = zone()
        t = park(z, seconds=20)
        self.assertGreater(z.states[5].score, 0)
        z.update([(5, ABOVE, "car", 0.9)], t, SHAPE)
        self.assertIn(5, z.states)
        self.assertFalse(z.states[5].inside)

    def test_a_moving_vehicle_accrues_at_the_reduced_rate(self):
        # Traffic crawling through must not reach the threshold at the same
        # rate as something actually parked.
        z, t, x = zone(), 0.0, 100
        while x < 400:
            z.update([(7, passing(x), "car", 0.9)], t, SHAPE)
            t += 0.5
            x += 20
        moving = z.states[7].score
        self.assertGreater(moving, 0)
        self.assertLess(moving, t * 0.5, "moving vehicle accrued near the stopped rate")

    def test_leaving_the_zone_decays_the_score(self):
        z = zone()
        t = park(z, seconds=20)
        before = z.states[5].score
        for _ in range(10):
            z.update([(5, ABOVE, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertLess(z.states[5].score, before - 5)

    def test_it_alerts_once_at_the_threshold(self):
        z = zone(alert_score=5)
        fired = []
        t = 0.0
        while t < 20:
            fired += z.update([(5, PARKED, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertEqual(len(fired), 1, "alerted more than once for one stay")
        self.assertEqual(fired[0]["label"], "car")
        self.assertGreaterEqual(fired[0]["score"], 5)

    def test_two_separate_vehicles_parked_near_each_other_both_alert(self):
        # The reported bug: a motorcycle parked right in front of a truck —
        # two distinct, non-overlapping vehicles — each independently reached
        # the threshold, but the truck's alert spatially "cooled down" the
        # whole area around it (COOLDOWN_CENTER_DIST is normalised by the
        # WIDER box, so a truck's radius reaches a motorcycle a full
        # vehicle-length away) and the motorcycle never got its own alert.
        truck = (100, 150, 350, 300)          # wide box
        bike = (380, 220, 460, 300)           # does not overlap `truck` at all
        z = zone(alert_score=5)
        fired = []
        t = 0.0
        while t < 10:
            fired += z.update(
                [(1, truck, "truck", 0.9), (2, bike, "motorcycle", 0.9)], t, SHAPE)
            t += 0.5
        labels = sorted(f["label"] for f in fired)
        self.assertEqual(labels, ["motorcycle", "truck"],
                          "a nearby but distinct vehicle's alert was swallowed "
                          "by the other one's spatial cooldown")


class IdentityChurnTests(SimpleTestCase):
    """The reported bug: traffic going past reset the obstruction timer."""

    def _occlude_then_return(self, z, t, new_id=9):
        """One frame where the parked car is hidden by a passer, then it comes
        back under `new_id` while the passer drives on."""
        z.update([(12, passing(180), "car", 0.9)], t, SHAPE)
        t += 0.5
        x = 260
        for _ in range(8):
            dets = [(new_id, PARKED, "car", 0.9)]
            if x < 560:
                dets.append((12, passing(x), "car", 0.9))
                x += 60
            z.update(dets, t, SHAPE)
            t += 0.5
        return t

    def test_a_passing_vehicle_does_not_steal_the_banked_seconds(self):
        # This is the regression. The passer used to inherit the whole score
        # simply by being the first new id near a momentarily-unseen one.
        z = zone()
        t = park(z, seconds=40)
        z.update([(12, passing(180), "car", 0.9)], t, SHAPE)
        self.assertEqual(z.states[12].score, 0.0, "the passer inherited the parked car's time")

    def test_the_parked_vehicle_keeps_its_time_under_a_new_id(self):
        z = zone()
        t = park(z, seconds=40)
        banked = z.states[5].score
        self._occlude_then_return(z, t)
        self.assertGreaterEqual(z.states[9].score, banked - 1,
                                "the obstruction restarted from zero")

    def test_the_passer_keeps_only_what_it_earned(self):
        z = zone()
        t = park(z, seconds=40)
        self._occlude_then_return(z, t)
        self.assertLess(z.states[12].score, 2)

    def test_the_handover_costs_about_a_second(self):
        # The claimant must hold still before it can absorb, so a little credit
        # is lost. It has to stay well inside PRESENCE_GRACE, or the lost score
        # would start decaying before anyone could claim it.
        z = zone()
        t = park(z, seconds=40)
        banked = z.states[5].score
        self._occlude_then_return(z, t)
        self.assertLess(banked - z.states[9].score, 2.0)

    def test_a_track_absorbs_at_most_one_lost_score(self):
        # Otherwise one long-parked vehicle sitting where several tracks have
        # come and gone could collect all of them and alert far too early.
        z = zone()
        t = park(z, seconds=40)
        t = self._occlude_then_return(z, t)
        claimant = z.states[9]
        self.assertTrue(claimant.adopted)
        taken = claimant.score

        # Offer it a second lost track, right on the same spot.
        ghost = VehicleState(77, t)
        ghost.box, ghost.score, ghost.last_seen = PARKED, 500.0, t
        z.states[77] = ghost
        z._absorb_lost(claimant, t, current_ids={9})

        self.assertEqual(claimant.score, taken, "absorbed a second lost score")
        self.assertIn(77, z.states, "consumed a lost track without taking it")

    def test_an_already_alerted_vehicle_does_not_alert_again_under_a_new_id(self):
        # The spatial cooldown covers this too, but only for 120s — the latch
        # has to travel with the score or a long stay would re-report forever.
        z = zone(alert_score=5)
        t = 0.0
        fired = []
        while t < 20:
            fired += z.update([(5, PARKED, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertEqual(len(fired), 1)
        self._occlude_then_return(z, t)
        self.assertTrue(z.states[9].alerted, "the alerted latch did not transfer")

    def test_a_vehicle_parking_somewhere_else_does_not_inherit(self):
        # Near enough by centre distance, but not sitting ON the old box.
        z = zone()
        t = park(z, seconds=40)
        far = (330, 200, 450, 300)           # adjacent bay, no real overlap
        for _ in range(10):
            z.update([(9, far, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertLess(z.states[9].score, 10, "inherited a neighbour's time")
        self.assertFalse(z.states[9].adopted)


class ForgivingGapTests(SimpleTestCase):
    """A vehicle that is merely NOT DETECTED has not left: it loses time slowly and
    its seconds can be handed to a new id for 30 s."""

    def test_a_hidden_vehicle_loses_time_slowly(self):
        from core.vision import obstruction_zone as oz
        z = zone()
        t = park(z, seconds=40)
        banked = z.states[5].score
        # nothing detected for 12 s (a truck passing, a missed night frame)
        for i in range(24):
            z.update([], t + i * 0.5, SHAPE)
        lost = banked - z.states[5].score
        # 12 s unseen: 2 s of grace, then 10 s at the slow rate
        self.assertAlmostEqual(lost, 10 * oz.MISSING_DECAY_PER_SEC, delta=1.0)
        self.assertLess(lost, 10 * oz.DECAY_PER_SEC / 2)

    def test_a_vehicle_seen_driving_off_still_loses_time_fast(self):
        from core.vision import obstruction_zone as oz
        z = zone()
        t = park(z, seconds=40)
        banked = z.states[5].score
        for i in range(10):                      # detected, but now above the zone
            z.update([(5, ABOVE, "car", 0.9)], t + i * 0.5, SHAPE)
        self.assertGreater(banked - z.states[5].score, 4 * oz.DECAY_PER_SEC)

    def test_a_lost_vehicles_time_is_kept_for_30_seconds(self):
        from core.vision import obstruction_zone as oz
        self.assertEqual(oz.FORGET_AFTER, 30.0)
        z = zone()
        t = park(z, seconds=40)
        banked = z.states[5].score
        t += 20.0                                # unseen for 20 s, then back under a new id
        t = park(z, tid=9, seconds=6, start=t)
        self.assertGreater(z.states[9].score, banked - 20 * oz.MISSING_DECAY_PER_SEC - 5)

    def test_the_new_defaults(self):
        from core.vision import obstruction_zone as oz
        self.assertEqual(oz.ALERT_SCORE, 120.0)       # 2 minutes
        self.assertEqual(oz.ENTER_FRACTION, 0.35)



class RunLedgerTests(SimpleTestCase):
    """What the run RECORDS about each vehicle, for checking it against the
    clip afterwards. `states` cannot answer that — it is working memory, and a
    vehicle is deleted from it shortly after it leaves, which is most of what
    an accuracy table is about.
    """

    def test_it_records_when_a_vehicle_entered_and_was_last_inside(self):
        z = zone()
        end = park(z, tid=5, seconds=20.0, start=10.0)
        row = z.seen[5]
        self.assertAlmostEqual(row["first_inside"], 10.0, places=1)
        self.assertAlmostEqual(row["last_inside"], end - 0.5, places=1)
        self.assertTrue(row["ever_inside"])

    def test_an_inherited_timer_keeps_the_vehicle_s_real_entry_time(self):
        """When the tracker renumbers a parked vehicle, the banked seconds and
        the display id carry over -- and so must the entry time. Reporting the
        NEW track's entry says the vehicle arrived later than it did, by
        exactly the seconds just inherited, which is wrong in the one place it
        matters: an accuracy table compared against a stopwatch.
        """
        z = zone()
        park(z, tid=5, seconds=16.0, start=0.0)          # banks ~16s as #5
        entered = z.states[5].first_inside
        self.assertAlmostEqual(entered, 0.0, places=1)

        # Same place, new tracker id, after a gap short enough to still match.
        t = 17.0
        while t < 40.0:
            z.update([(9, PARKED, "car", 0.9)], t, SHAPE)
            t += 0.5

        st = z.states[9]
        self.assertEqual(st.display_id, 5)               # the identity carried over
        self.assertGreater(st.inherited_seconds, 10)     # so did the seconds
        self.assertAlmostEqual(st.first_inside, entered, places=1)
        self.assertAlmostEqual(z.seen[5]["first_inside"], entered, places=1)

    def test_the_ledger_keeps_the_earliest_entry_not_the_latest_state_s(self):
        """One identity can be carried by several states in a row -- the
        tracker drops a parked vehicle and renumbers it, or forgets it and
        starts fresh. The last state to write has only its OWN, later, entry
        time; taking that verbatim reported a motorcycle that parked at 0:13 as
        entering at 2:29, after the alert it had already caused.
        """
        z = zone()
        park(z, tid=5, seconds=10.0, start=0.0)
        first = z.seen[5]["first_inside"]
        self.assertAlmostEqual(first, 0.0, places=1)

        # The same display id, written again by a state that entered later.
        st = VehicleState(5, 100.0)
        st.display_id = 5
        st.label = "car"
        st.first_inside = 100.0
        st.last_inside = 120.0
        z._remember(st, 120.0)

        self.assertAlmostEqual(z.seen[5]["first_inside"], first, places=1)
        self.assertAlmostEqual(z.seen[5]["last_inside"], 120.0, places=1)

    def test_a_vehicle_that_drove_off_is_still_in_the_ledger(self):
        # The point of the ledger. After FORGET_AFTER the state is gone, and
        # with it any way to say what the system thought that car did.
        z = zone()
        park(z, tid=5, seconds=5.0)
        t = 5.0
        while t < 200.0:                       # long past FORGET_AFTER
            z.update([], t, SHAPE)
            t += 1.0
        self.assertNotIn(5, z.states)
        self.assertIn(5, z.seen)
        self.assertAlmostEqual(z.seen[5]["first_inside"], 0.0, places=1)

    def test_an_alert_carries_the_moment_the_vehicle_entered(self):
        """So "entered 0:11, alerted 2:11" can be read off the alert itself
        rather than worked backwards from the dwell."""
        z = zone(alert_score=10)
        fired = []
        t = 0.0
        while t < 20.0 and not fired:
            fired = z.update([(5, PARKED, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertTrue(fired)
        hit = fired[0]
        self.assertAlmostEqual(hit["first_inside"], 0.0, places=1)
        self.assertEqual(hit["display_id"], 5)
        self.assertGreaterEqual(hit["score"], 10)
        self.assertGreater(hit["fraction"], 0)
        self.assertAlmostEqual(z.seen[5]["alerted_at"], hit["t"], places=3)

    def test_a_vehicle_that_never_entered_is_recorded_as_such(self):
        """An FN and a vehicle that was never in the zone are different
        failures and the table has different columns for them."""
        z = zone()
        t = 0.0
        while t < 5.0:
            z.update([(7, ABOVE, "car", 0.9)], t, SHAPE)
            t += 0.5
        row = z.seen.get(7)
        if row is not None:                    # outside vehicles may not be stated
            self.assertFalse(row["ever_inside"])
            self.assertIsNone(row["first_inside"])

    def test_the_ledger_cannot_grow_without_bound_on_a_live_run(self):
        z = zone()
        for tid in range(ObstructionZone.MAX_REMEMBERED + 25):
            z.update([(tid, PARKED, "car", 0.9)], tid * 0.1, SHAPE)
        self.assertLessEqual(len(z.seen), ObstructionZone.MAX_REMEMBERED)

    def test_making_room_never_drops_a_vehicle_that_alerted(self):
        """The oldest rows include the vehicle parked since the clip began --
        the one the rule exists to catch. Evicting by age deleted a car that
        had ALERTED, and the run's table then reported it as never alerting,
        which in an accuracy count reads as a miss the system did not make."""
        z = zone(alert_score=5)
        t = 0.0
        while t < 12.0:                                  # #1 parks and alerts
            z.update([(1, PARKED, "car", 0.9)], t, SHAPE)
            t += 0.5
        self.assertIsNotNone(z.seen[1]["alerted_at"])

        # Then a flood of pass-bys, far more than the ledger may hold.
        for i in range(ObstructionZone.MAX_REMEMBERED + 50):
            z.update([(1000 + i, passing(i % 400), "car", 0.9)], t, SHAPE)
            t += 0.05

        self.assertIn(1, z.seen, "the alerting vehicle must survive")
        self.assertIsNotNone(z.seen[1]["alerted_at"])
        self.assertLessEqual(len(z.seen), ObstructionZone.MAX_REMEMBERED)

    def test_a_vehicle_with_banked_time_also_survives_the_cull(self):
        z = zone(alert_score=600)
        park(z, tid=2, seconds=20.0)
        t = 20.0
        for i in range(ObstructionZone.MAX_REMEMBERED + 50):
            z.update([(2000 + i, passing(i % 400), "car", 0.9)], t, SHAPE)
            t += 0.05
        self.assertIn(2, z.seen)
        self.assertGreater(z.seen[2]["max_score"], 0)


class ClockFormatTests(SimpleTestCase):
    def test_seconds_read_as_a_scrub_bar_position(self):
        from core.management.commands.watch_parking import Command
        self.assertEqual(Command._clock(0), "0:00")
        self.assertEqual(Command._clock(11), "0:11")
        self.assertEqual(Command._clock(131.6), "2:11")
        self.assertEqual(Command._clock(None), "-")
