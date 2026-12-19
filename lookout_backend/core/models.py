import os
import re
import uuid
from datetime import time

from django.conf import settings
from django.contrib.auth.models import AbstractUser
from django.db import models
from django.db.models.functions import Lower

from core.constants import ZAMBOANGA_BARANGAYS
from core.vision.scoring import LEVEL_CHOICES as SCORE_LEVEL_CHOICES

_PUNCTUATION_RE = re.compile(r"[^\w\s]")
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_name(first_name, middle_name, last_name):
    """lowercase, strip, collapse whitespace, strip punctuation — suffix is
    deliberately excluded so 'Dela Cruz, Juan Jr.' and '... Sr.' still
    normalize to the same person for exact-match lookups."""
    raw = " ".join(part for part in (first_name, middle_name, last_name) if part)
    no_punct = _PUNCTUATION_RE.sub("", raw)
    return _WHITESPACE_RE.sub(" ", no_punct).strip().lower()


_PH_MOBILE_RE = re.compile(r"^9\d{9}$")


def normalize_ph_mobile(raw):
    """Reduce any way a Philippine mobile number gets written to one E.164 form.

    0917..., +63917..., 63917... and 0063917... are the same number. Which one
    an operator types depends on where they copied it from, so the digits are
    canonicalised on the way IN -- a number is stored once, the way a gateway
    wants it, instead of every future reader having to re-guess the spelling.

    Blank stays blank: having no number on file is the normal state of an
    account, not an error. A non-empty value that is not a PH mobile raises
    ValueError, so a typo surfaces as a 400 at the serializer rather than as a
    row that can never receive anything.
    """
    # Only a genuinely empty value reads as "no number". Text that contained
    # SOMETHING but no usable digits is a typo, and falls through to the
    # rejection below -- treating it as blank would quietly delete a number
    # that was already on file.
    if not str(raw or "").strip():
        return ""
    digits = re.sub(r"\D", "", str(raw))
    digits = digits.lstrip("0")               # trunk 0, or the 00 of an IDD prefix
    if digits.startswith("63"):               # country code
        digits = digits[2:]
    if not _PH_MOBILE_RE.match(digits):
        raise ValueError("Enter a valid Philippine mobile number, e.g. 0917 123 4567.")
    return f"+63{digits}"


class User(AbstractUser):
    class Role(models.TextChoices):
        ADMIN = "admin", "Administrator"
        DISPATCHER = "dispatcher", "Dispatcher"
        OFFICER = "officer", "Officer"
        BOTH = "both", "Officer & Dispatcher"

    role = models.CharField(max_length=20, choices=Role.choices, default=Role.OFFICER)
    display_name = models.CharField(max_length=150, blank=True)
    must_change_password = models.BooleanField(default=False)
    # Mobile number for out-of-band notification, held in E.164 (+639XXXXXXXXX)
    # by normalize_ph_mobile.
    #
    # It lives on the ACCOUNT, not only on Officer, because an admin and a
    # dispatcher have no Officer row at all and they are the accounts that see
    # an alert first. `Officer.phone` predates this column and is kept for
    # officers with no account (`Officer.user` is nullable); wherever an account
    # does exist, THIS is the number that counts -- set_account_phone is the one
    # writer of either, so the two cannot drift apart.
    # max_length matches Officer.phone, so a legacy value that reaches here
    # unparsed cannot be truncated on the way across.
    phone = models.CharField(max_length=30, blank=True)
    # Opt-IN, per account. Off by default, and a blank `phone` means nothing is
    # sent whatever this says: an outbound channel billed per message should
    # start silent and be switched on deliberately for a known number, not
    # inherited by every account that happens to exist.
    sms_alerts = models.BooleanField(default=False)

    def set_account_phone(self, raw):
        """The only place a user's number is written. Normalizes, then mirrors
        the result onto the linked Officer row so the personnel roster can
        never show a number the account itself no longer has."""
        self.phone = normalize_ph_mobile(raw)
        self.save(update_fields=["phone"])
        officer = getattr(self, "officer_profile", None)
        if officer is not None and officer.phone != self.phone:
            officer.phone = self.phone
            officer.save(update_fields=["phone"])
        return self.phone

    def __str__(self):
        return self.display_name or self.username


class EmailVerificationCode(models.Model):
    email = models.EmailField()
    code = models.CharField(max_length=6)
    # Which account asked, for the change-email flow only. Null for the
    # registration and password-reset codes, which are issued to an address
    # before -- or without -- a session. change_email_confirm requires a row
    # that names the caller, so a code minted by one of those flows, or by a
    # different user, cannot be spent to move somebody's email address.
    user = models.ForeignKey(
        "User", null=True, blank=True, on_delete=models.CASCADE, related_name="email_codes",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    verified = models.BooleanField(default=False)
    used = models.BooleanField(default=False)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.email} - {self.code}"


def _next_code(model, prefix, width=2, field="code"):
    last = model.objects.order_by(f"-{field}").first()
    if last:
        try:
            n = int(getattr(last, field).split("-")[-1]) + 1
        except (ValueError, IndexError):
            n = model.objects.count() + 1
    else:
        n = 1
    return f"{prefix}-{str(n).zfill(width)}"


class Zone(models.Model):
    name = models.CharField(max_length=100, unique=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class ViolationType(models.Model):
    code = models.SlugField(max_length=30, unique=True)
    label = models.CharField(max_length=100)
    color = models.CharField(max_length=7, default="#64748b")
    icon = models.CharField(max_length=10, blank=True)

    def __str__(self):
        return self.label


class Camera(models.Model):
    class Status(models.TextChoices):
        ONLINE = "online", "Online"
        DEGRADED = "degraded", "Degraded"
        OFFLINE = "offline", "Offline"

    code = models.CharField(max_length=20, unique=True, blank=True)
    name = models.CharField(max_length=150)
    zone = models.ForeignKey(Zone, on_delete=models.SET_NULL, null=True, related_name="cameras")
    # Free-text street address, set per camera from the Live Feeds page.
    #
    # Separate from `zone`, which is a barangay subdivision and too coarse to
    # dispatch against -- "Zone 3" does not tell a tanod which street to walk
    # to. An alert inherits this, so where the camera IS becomes where the
    # violation HAPPENED, which is the only location the system can honestly
    # claim: it knows which camera saw the event, not where in the frame the
    # person stood.
    address = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.ONLINE)
    fps = models.PositiveSmallIntegerField(default=0)
    last_motion_at = models.DateTimeField(null=True, blank=True)
    image_url = models.URLField(blank=True)
    # RTSP URL for a live camera (e.g. rtsp://user:pass@192.168.1.64:554/...).
    # Browsers cannot play RTSP, so the dashboard never receives this directly —
    # the /cameras/{id}/snapshot/ endpoint reads it server-side, pulls a JPEG
    # from the camera, and streams that to the grid. Credentials therefore stay
    # on the backend and are never exposed by the serializer.
    #
    # May be blank on a machine that supplies the URL through STREAM_URL in its
    # .env instead; read `resolved_stream_url`, never this field directly.
    stream_url = models.CharField(max_length=500, blank=True)
    # Road-edge lines for parking-obstruction monitoring: {"left": {"points":
    # [[x,y],...], "side": 1}, "right": {...}}, in the pixel coordinates of
    # whatever frame size they were drawn against (edges_width/edges_height).
    # Empty dict means no obstruction config — watch_parking falls back to
    # plain dwell detection. watch_parking scales these to the camera's actual
    # capture resolution at read time, since that resolution is not
    # guaranteed to match what the edges were drawn on.
    edges = models.JSONField(default=dict, blank=True)
    edges_width = models.PositiveIntegerField(null=True, blank=True)
    edges_height = models.PositiveIntegerField(null=True, blank=True)
    obstruction_pct = models.PositiveSmallIntegerField(default=35)
    obstruction_minutes = models.FloatField(default=2.0)

    class Meta:
        ordering = ["code"]

    @property
    def resolved_stream_url(self):
        """The RTSP URL to actually use: the saved one, else settings.STREAM_URL.

        Every consumer (the snapshot proxy, the live monitor, Run Detection
        against the live camera) must read this rather than `stream_url`, so
        the .env fallback applies everywhere or nowhere -- a camera that the
        monitor can start but the snapshot endpoint calls unconfigured is worse
        than one that is plainly unset.

        The saved value wins so that typing a URL into Live Feeds still takes
        effect on a machine that also has STREAM_URL in its .env.

        "-TEST" cameras are excluded: they exist only to tag alerts from
        uploaded footage and have no stream of their own, so inheriting the
        real camera's URL would make them claim to be live.
        """
        if self.stream_url:
            return self.stream_url
        if self.code and self.code.endswith("-TEST"):
            return ""
        return settings.STREAM_URL

    @property
    def is_live(self):
        return bool(self.resolved_stream_url)

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Camera, "CAM")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"


class Officer(models.Model):
    class Status(models.TextChoices):
        RESPONDING = "responding", "Responding"
        ON_DUTY = "on-duty", "On Duty"
        OFF_DUTY = "off-duty", "Off Duty"

    code = models.CharField(max_length=20, unique=True, blank=True)
    user = models.OneToOneField(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="officer_profile")
    name = models.CharField(max_length=150)
    badge = models.CharField(max_length=20, blank=True)
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.ON_DUTY)
    location = models.CharField(max_length=100, blank=True)
    phone = models.CharField(max_length=30, blank=True)
    shift = models.CharField(max_length=50, blank=True)
    joined_date = models.DateField(null=True, blank=True)

    class Meta:
        ordering = ["code"]

    @property
    def sms_alerts(self):
        """Whether this officer has opted in to text notification.

        Read-only and derived: the switch belongs to the ACCOUNT (an officer
        with no login cannot have consented to anything), so there is one
        answer for an officer however it is reached. Writing it goes through
        the user -- see OfficerSerializer.update.
        """
        return bool(self.user_id and self.user.sms_alerts)

    def save(self, *args, **kwargs):
        if not self.code:
            self.code = _next_code(Officer, "OFC")
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.code} - {self.name}"


class Alert(models.Model):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        DISPATCHED = "dispatched", "Dispatched"
        ACKNOWLEDGED = "acknowledged", "Dismissed"
        RESOLVED = "resolved", "Resolved"

    code = models.CharField(max_length=20, unique=True, blank=True)
    type = models.ForeignKey(ViolationType, on_delete=models.PROTECT, related_name="alerts")
    status = models.CharField(max_length=15, choices=Status.choices, default=Status.ACTIVE)
    camera = models.ForeignKey(Camera, on_delete=models.SET_NULL, null=True, related_name="alerts")
    timestamp = models.DateTimeField()
    confidence = models.FloatField()
    description = models.TextField(blank=True)
    image_url = models.URLField(blank=True)
    # ~10s evidence clip with detection boxes drawn, written by the watchers'
    # ClipRecorder. Blank for older alerts / still-only detectors.
    video_url = models.URLField(blank=True)
    # Unannotated evidence clip at full source frame rate/resolution — cut
    # directly from the source file, or from a live raw-frame buffer for a
    # stream source. Blank for alerts created before this field existed, or
    # when the cut/buffer save failed.
    raw_video_url = models.URLField(blank=True)
    officers_assigned = models.ManyToManyField(Officer, blank=True, related_name="alerts")
    # The dispatcher/admin who most recently assigned officers_assigned —
    # distinct from officers_assigned itself, which is OFFICERS (who attends),
    # not the dispatching account (who dispatched them). Needed so a
    # dispatcher's personal counters and Records view can be scoped to "mine"
    # (AlertViewSet.perform_update sets this; request_reassignment clears it
    # back to null, same moment officers_assigned empties and
    # needs_reassignment is set — nobody currently owns the assignment).
    # SET_NULL, not CASCADE/PROTECT: a deleted dispatcher account should not
    # take the alert's assignment history down with it.
    assigned_by = models.ForeignKey(
        "User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="assigned_alerts",
    )
    # WHEN assigned_by was set — its own field, not reused from reviewed_at.
    # An officer who later resolves/dismisses their own assignment writes
    # reviewed_at at that moment, which is a different time than when they
    # were assigned; Records needs both, not one standing in for the other.
    assigned_at = models.DateTimeField(null=True, blank=True)
    # Set when the only/last officer on this alert asks off it (an emergency,
    # a conflicting call, etc.) — AlertViewSet.request_reassignment. Cleared
    # the moment anyone is newly assigned again (perform_update). Status goes
    # back to ACTIVE at the same time, same as a fresh unassigned alert, so
    # this flag is what tells "nobody has looked at it yet" apart from
    # "somebody was on it and dropped off" for the dispatcher reading the list.
    needs_reassignment = models.BooleanField(default=False)
    suspect = models.CharField(max_length=150, blank=True)
    notes = models.TextField(blank=True)
    # --- "likely dropped by" (improper disposal) ---------------------------
    # A bag on the pavement identifies nobody, so disposal also saves a crop of
    # whoever was beside it as it appeared -- taken from the window around the
    # DROP, not the alert, which can be a minute later with the street empty.
    # Blank for every other detector and for alerts predating this.
    suspect_image_url = models.URLField(blank=True)

    class SuspectStatus(models.TextChoices):
        PERSON = "person", "Person identified"
        # Person detection found nobody, but something was still moving where
        # the object landed. A shape beside the bag beats nothing at all.
        CARRIER = "carrier", "Moving carrier only"
        # Explicitly recorded rather than left blank, so the card can say "no
        # suspect captured -- review video" instead of silently showing a gap
        # that reads as a bug.
        NONE = "none", "No suspect captured"

    suspect_status = models.CharField(
        max_length=10, blank=True, choices=SuspectStatus.choices)
    # When the owner was last seen beside the object, for alerts held by the
    # abandoned-object rule. Null when nobody was ever detected there.
    owner_left_at = models.DateTimeField(null=True, blank=True)
    # Position IN THE FOOTAGE, in seconds, for a run over an uploaded clip.
    # `timestamp` above is wall clock -- the moment the detector reached this
    # point, which on a clip processed at half speed is nowhere near where the
    # violation sits in the video. Null for live-camera alerts, where the two
    # are the same thing.
    footage_offset = models.FloatField(null=True, blank=True)
    # Seconds INTO THE RAW EVIDENCE CLIP at which the detector fired, so the
    # player can mark it and jump there. `footage_offset` above is a position
    # in the ORIGINAL uploaded video; this one is a position in the short clip
    # cut out of it, which is a different number and the only one the <video>
    # element can seek to.
    #
    # Null means "not markable", and both cases are real rather than missing
    # data: a LIVE source has no seekable file to cut from, so its raw clip is
    # a rolling pre-roll buffer whose last frame IS the detection; and the
    # ANNOTATED clip is a pre-roll buffer for the same reason. A marker at the
    # end of a clip tells a viewer nothing they cannot see.
    #
    # Accurate to keyframe granularity: cut_raw_clip seeks with -ss before -i,
    # which snaps to the preceding keyframe, so the real moment can sit a
    # little later in the file than this says.
    clip_offset = models.FloatField(null=True, blank=True)
    # The same thing for the ANNOTATED clip, which is a different length and
    # therefore a different number. One field cannot serve both: the raw clip
    # is cut from the source with a fixed lead-in, while the annotated one is
    # whatever the recorder's rolling buffer held when it was written.
    #
    # It also MOVES. The annotated clip is saved twice — once as the alert is
    # filed, when the detection is its last frame, and again once the post-roll
    # has played, when the detection sits in the middle. The second write
    # replaces both the clip and this offset.
    annotated_offset = models.FloatField(null=True, blank=True)
    # --- weighted-sum scoring (core/vision/scoring.py) ----------------------
    # `confidence` above is now the FINAL score for detectors that have been
    # ported to the scoring model — an estimate of "how likely is this a
    # violation", not "how sure is YOLO that this is a bottle". `level` is the
    # band that score fell into, and is what the dashboard should badge on.
    # Blank for detectors still on the old hard-gate chain.
    level = models.CharField(max_length=10, blank=True, choices=SCORE_LEVEL_CHOICES)
    # The HIGHEST band this event ever reached, which is what decides where it is
    # listed. `level` above moves both ways — a Possible event whose cues fade
    # drops back to Monitoring — and listing on it alone made an event that had
    # already earned a reviewer's attention disappear from Potential Violations
    # mid-review. The two are shown differently on purpose: the badge reads the
    # CURRENT status (that is the live truth), the list membership reads this.
    # Never decreases; see IncidentMixin._incident_write.
    peak_level = models.CharField(max_length=10, blank=True, choices=SCORE_LEVEL_CHOICES)
    # The last moment the object cue was ON for this event. A Monitoring event is
    # "active" while this is recent; it ends when the object goes away. Null on
    # alerts from before spec v6.
    last_seen_at = models.DateTimeField(null=True, blank=True)
    # The full cue vector: which indicators fired, their weights, the
    # multipliers, and anything suppressed as redundant or abstained. Kept even
    # for alerts that barely cleared the bar, because this is the training data
    # calibrate_weights fits the final weights against — discarding it would
    # discard every labelled example.
    cues = models.JSONField(default=dict, blank=True)
    # Set by an officer/admin reviewing the alert: was this a real violation?
    # Null until reviewed. This is the LABEL for calibration — without it the
    # cue vectors above have no target to fit.
    reviewed_valid = models.BooleanField(null=True, blank=True)
    # WHO reviewed the footage and closed the alert, and when — the officer or
    # dispatcher who dismissed it or marked it resolved. A record saying a
    # violation was dismissed, without saying who dismissed it, is not an
    # audit trail: that is a decision not to act on a reported violation, and
    # somebody has to own it.
    #
    # Stamped server-side from the requesting user on the status transition
    # (see AlertViewSet.perform_update) and never accepted from the client, or
    # a reviewer could attribute their own call to someone else. Cleared again
    # if the alert is reopened.
    reviewed_by = models.ForeignKey(
        "User", on_delete=models.SET_NULL, null=True, blank=True,
        related_name="reviewed_alerts",
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)

    # What the OBJECT DETECTOR was sure of: the YOLO confidence of the box
    # that anchored this alert, 0-1. Kept separate from `confidence` above,
    # which is the violation likelihood across every indicator.
    #
    # They answer different questions and were being conflated on the violation
    # card. "How sure is the model that this is a bottle?" is not "how likely is
    # it that this is a drinking violation?" -- a crisp bottle detection on a
    # man walking home is high on the first and low on the second, and that gap
    # is the whole point of the scoring layer.
    object_confidence = models.FloatField(null=True, blank=True)

    # --- "flagged vehicle" crop (illegal parking only) ----------------------
    # Which vehicle, specifically. The zone rule judges every vehicle on the
    # road at once, so a busy frame routinely has several boxes coloured the
    # same "accruing" orange, and the one that actually crossed the threshold
    # is otherwise only findable by eye against the dwell timers printed on
    # each box. This is that one vehicle's box, cropped (with a margin, so its
    # own on-screen label comes with it) from the exact frame the alert fired
    # on -- the same disambiguation `suspect_image_url` gives disposal, but
    # for "which box" instead of "which person". Blank for every other
    # detector and for alerts predating this.
    flagged_vehicle_image_url = models.URLField(blank=True)

    # --- "what the detector showed the model" crop (improper disposal only) ---
    # The exact crop handed to the YOLO-World zero-shot check (core/vision/
    # disposal.confirm) for the verdict this alert's Object confidence is
    # built from -- the disposal equivalent of flagged_vehicle_image_url
    # above: a reviewer looking at "85% conf" has no way to tell what the
    # model was actually shown, padded and with bystanders trimmed off, versus
    # the full scene the evidence photo shows. Re-saved on an upgrade so it
    # tracks whichever verdict the card is currently badged on. Blank for
    # every other detector and for alerts predating this.
    object_crop_image_url = models.URLField(blank=True)

    # --- AI checker (core/vision/ai_checker.py), spec v6 section 8 ------------
    # {"state": "pending" | "done" | "unavailable", "reply": {...the validated JSON...},
    #  "model", "seconds", "frame_files": [urls of the frames sent], "system_note",
    #  "trigger_level", "error"}. Empty when the checker was off. The suggested status and
    # the badge are NOT stored: they are recomputed from this and the CURRENT official
    # status every time the alert is read (core/vision/ai_status.ai_context).
    ai = models.JSONField(default=dict, blank=True)

    # Status changes, assignment, dismissal, resolution, reopening: see core/timeline.py.
    timeline = models.JSONField(default=list, blank=True)

    class Meta:
        # Newest CREATED first, not newest "timestamp": an uploaded clip's alerts carry the time the
        # footage was recorded (which may be weeks ago), and must still appear on the first page
        # of the list the dashboard and the officer app load.
        ordering = ["-id"]

    def save(self, *args, **kwargs):
        if self.code:
            return super().save(*args, **kwargs)
        # The next code is read, then used: two detectors raising an alert in the
        # same instant read the same "last" row and both write ALT-0551. The
        # second used to die on the UNIQUE constraint -- and a detector that
        # dies loses everything it had buffered. Take the next number and retry.
        from django.db import IntegrityError, transaction
        for attempt in range(8):
            self.code = _next_code(Alert, "ALT", width=4)
            try:
                with transaction.atomic():
                    return super().save(*args, **kwargs)
            except IntegrityError:
                if attempt == 7 or not Alert.objects.filter(code=self.code).exists():
                    raise
                self.code = ""

    def __str__(self):
        return self.code


class Violator(models.Model):
    class Suffix(models.TextChoices):
        NONE = "", "—"
        JR = "Jr.", "Jr."
        SR = "Sr.", "Sr."
        II = "II", "II"
        III = "III", "III"
        IV = "IV", "IV"

    first_name = models.CharField(max_length=100)
    last_name = models.CharField(max_length=100)
    middle_name = models.CharField(max_length=100, blank=True)
    suffix = models.CharField(max_length=5, choices=Suffix.choices, blank=True)
    # Auto-generated in save() from first+middle+last (suffix excluded) — the
    # exact-match half of violator search, and how repeat citations for the
    # same typed name resolve to one record without a fuzzy pass.
    normalized_name = models.CharField(max_length=310, db_index=True, editable=False)
    # Prior full names this record has absorbed via merge() — see
    # ViolatorViewSet.merge. Plain strings, not FKs: the loser row is gone.
    aliases = models.JSONField(default=list, blank=True)
    first_seen = models.DateTimeField(auto_now_add=True)
    # Bumped on every new citation for this violator (see
    # CitationViewSet.perform_create) — NOT auto_now, since an unrelated edit
    # (e.g. a merge appending an alias) shouldn't count as a new sighting.
    last_seen = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["last_name", "first_name"]

    def save(self, *args, **kwargs):
        self.normalized_name = normalize_name(self.first_name, self.middle_name, self.last_name)
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.last_name}, {self.first_name} {self.suffix}".strip()


class Citation(models.Model):
    class Barangay(models.TextChoices):
        TETUAN = "TETUAN", "Tetuan"

    alert = models.ForeignKey(Alert, on_delete=models.SET_NULL, null=True, blank=True, related_name="citations")
    violator = models.ForeignKey(Violator, on_delete=models.PROTECT, related_name="citations")
    # Snapshot of exactly what was typed on THIS citation — kept even after
    # `violator` is set/merged, so a later merge (which can rewrite which
    # Violator a citation points to) never loses what was actually written
    # on the paper/screen at the time.
    first_name_entered = models.CharField(max_length=100)
    last_name_entered = models.CharField(max_length=100)
    middle_name_entered = models.CharField(max_length=100, blank=True)
    suffix_entered = models.CharField(max_length=5, choices=Violator.Suffix.choices, blank=True)
    officer = models.ForeignKey(Officer, on_delete=models.PROTECT, related_name="citations")
    barangay_of_violation = models.CharField(max_length=30, choices=Barangay.choices, default=Barangay.TETUAN)
    violator_barangay = models.CharField(max_length=50, choices=ZAMBOANGA_BARANGAYS)
    # The number given for the violator ON THIS CITATION, stored the way
    # normalize_ph_mobile writes it ("+639..."), blank when none was given. Kept
    # per citation rather than on Violator on purpose: a violator's number
    # changes (a destroyed SIM), and the history of numbers is then simply the
    # distinct values across their citations, newest first. It also survives
    # Violator.merge() for free, because merging only re-points the citations.
    violator_phone = models.CharField(max_length=20, blank=True, default="")
    violations = models.ManyToManyField(ViolationType, related_name="citations")
    notes = models.TextField(blank=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, related_name="citations")
    created_at = models.DateTimeField(auto_now_add=True)
    # Client-generated at citation-creation time (not send time) by the mobile
    # app, so a retried/queued submission after a timeout re-sends the same
    # key instead of minting a new one — see CitationViewSet.perform_create,
    # which treats a repeat client_uuid as "already filed" rather than
    # creating a duplicate. Null for the web dashboard, which doesn't queue.
    client_uuid = models.UUIDField(null=True, blank=True, unique=True, db_index=True)

    # ── Closure ────────────────────────────────────────────────────────────
    # A citation is OPEN until an admin records how it was settled (see
    # core/settlement.py). Settling never deletes it: it leaves the person's
    # Open records for their History. Reopening is allowed, and logged.
    class SettlementStatus(models.TextChoices):
        OPEN = "open", "Open"
        SETTLED = "settled", "Settled"

    class SettlementMethod(models.TextChoices):
        PAID = "paid", "Paid"
        COMMUNITY = "community", "Community service"
        BOTH = "both", "Paid and community service"
        WAIVED = "waived", "Waived"

    settlement_status = models.CharField(
        max_length=10, choices=SettlementStatus.choices, default=SettlementStatus.OPEN, db_index=True)
    settlement_method = models.CharField(max_length=12, choices=SettlementMethod.choices, blank=True, default="")
    settlement_amount = models.DecimalField(max_digits=10, decimal_places=2, null=True, blank=True)
    settlement_or_number = models.CharField(max_length=50, blank=True, default="")
    settlement_hours = models.DecimalField(max_digits=5, decimal_places=1, null=True, blank=True)
    settlement_remarks = models.TextField(blank=True, default="")
    # File NAME of the proof-of-payment image under settlement.PROOFS_ROOT (private).
    settlement_proof = models.CharField(max_length=80, blank=True, default="")
    settled_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="settled_citations")
    settled_at = models.DateTimeField(null=True, blank=True)
    # What the community service was: where, and the photo that shows it. Both
    # may be absent on records settled before these existed; the area is
    # optional even now, so nothing downstream may assume either has a value.
    settlement_area_cleaned = models.CharField(max_length=200, blank=True, default="")
    settlement_evidence = models.CharField(max_length=80, blank=True, default="")

    # The number written on the PAPER ticket the officer issued. Typed by a
    # person, never generated here. NULL = no ticket yet (many rows may be
    # NULL); otherwise unique ignoring case (the constraint below), with inner
    # spaces collapsed on the way in (settlement.normalize_ticket).
    ticket_id = models.CharField(max_length=50, null=True, blank=True)
    # Photo of that ticket and an attached report (PDF/JPG/PNG). Private files
    # under settlement.PROOFS_ROOT, admin-only to read.
    ticket_photo = models.CharField(max_length=80, blank=True, default="")
    report_file = models.CharField(max_length=80, blank=True, default="")
    report_name = models.CharField(max_length=255, blank=True, default="")
    report_size = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        constraints = [
            models.UniqueConstraint(Lower("ticket_id"), name="uniq_citation_ticket_id_ci"),
        ]

    def __str__(self):
        return f"Citation - {self.last_name_entered}, {self.first_name_entered} ({self.created_at:%Y-%m-%d})"


class CitationSettlementEvent(models.Model):
    """One line of a citation's closure history: settled, or reopened (with why).
    `snapshot` keeps what the settlement said, so a reopened citation does not
    lose the receipt or the amount it was once closed with."""

    class Action(models.TextChoices):
        SETTLED = "settled", "Settled"
        REOPENED = "reopened", "Reopened"

    citation = models.ForeignKey(Citation, on_delete=models.CASCADE, related_name="settlement_events")
    action = models.CharField(max_length=10, choices=Action.choices)
    by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    at = models.DateTimeField(auto_now_add=True)
    reason = models.TextField(blank=True, default="")
    snapshot = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["at", "id"]


class ZonePreset(models.Model):
    """The area drawn for one uploaded clip, remembered so the SAME clip uploaded again
    comes with its area already on the canvas.

    Keyed on file name + byte size, never the name alone: footage is routinely called
    "2.mkv", and two different clips with one name must not inherit each other's area.
    It is only ever a SUGGESTION -- the page seeds it into the ordinary editable canvas
    and the operator still presses Start -- so a stale one costs a glance, not a wrong
    run. Written every time a run starts with a drawn area (latest wins); `-TEST`
    cameras stay per-run scratch exactly as before.
    """
    source_filename = models.CharField(max_length=255)
    source_size = models.BigIntegerField()
    edges = models.JSONField(default=dict)
    edges_width = models.PositiveIntegerField()
    edges_height = models.PositiveIntegerField()
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = [("source_filename", "source_size")]

    def __str__(self):
        return f"Zone for {self.source_filename} ({self.source_size} bytes)"


class DetectionJob(models.Model):
    """An admin-triggered test run of one detector (watch_smoking etc.) against
    an uploaded video file, launched as a plain subprocess (see views.py) rather
    than through a task queue — a testing/demo tool, not a production pipeline.
    Alerts it produces are ordinary Alert rows, tagged onto a dedicated
    "<CODE>-TEST" camera so they're distinguishable from live-camera alerts.
    """

    class Status(models.TextChoices):
        RUNNING = "running", "Running"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled"

    violation_type = models.CharField(max_length=20)      # key into views.DETECTION_COMMANDS
    source_filename = models.CharField(max_length=255)    # original upload name, for display
    source_path = models.CharField(max_length=500)        # saved temp path (or a live camera's
                                                            # stream_url) — subprocess arg + cleanup
    # Set when this job runs against a live camera's stream_url instead of an
    # uploaded file — never cleaned up as a temp file (see _watch_detection_job),
    # and alerts land on this real camera rather than a synthetic "-TEST" one.
    camera = models.ForeignKey("Camera", on_delete=models.SET_NULL, null=True, blank=True,
                               related_name="detection_jobs")
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.RUNNING)
    pid = models.IntegerField(null=True, blank=True)
    # PIDs of detectors running ALONGSIDE the primary one for this job.
    #
    # Only the "everything" option uses it today: disposal shares no model
    # forward pass with the merged four, so running all five over one clip
    # means two processes, not one wider detector. They are tracked on the one
    # row because to an operator it was one Start — a second row would show as
    # a second run they did not ask for, and cancelling one would leave the
    # other going.
    extra_pids = models.JSONField(default=list, blank=True)
    started_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    # Tail of the subprocess's combined stdout/stderr log — only set on failure.
    error = models.TextField(blank=True)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, related_name="detection_jobs")
    # When the uploaded footage was recorded (local time, as typed). Passed to the detector as
    # --clock so the holdup time block and the drinking evening band use the footage's clock.
    recorded_at = models.CharField(max_length=20, blank=True)

    class Meta:
        ordering = ["-started_at"]

    def __str__(self):
        return f"{self.violation_type} job #{self.id} ({self.status})"


class UploadSession(models.Model):
    """One resumable, chunked upload of a source clip for a detection run.

    Why this exists: a 200 MB clip POSTed as a single multipart body is one
    request that has to survive from first byte to last. A dropped Wi-Fi frame,
    a tunnel hiccup or a proxy's request timeout 90% of the way through throws
    away all 200 MB with nothing to show for it, and a page refresh does the
    same — the browser cannot re-read a File it no longer holds, and the server
    has no half-finished work to continue from. Splitting the clip into
    CHUNK_BYTES pieces makes every request small enough to retry on its own,
    and leaves the finished pieces on disk; this row is the record of how far
    an upload got, so a retry (or a whole new tab) resumes instead of restarting.

    The pieces live in MEDIA_ROOT/uploads/partial/<id>/<index>.part and are
    concatenated into an ordinary MEDIA_ROOT/uploads clip by complete(), which
    hands back the same "<32 hex>_<safe name>" staged_token a one-shot upload
    produces. Past that point nothing downstream — DetectionJobViewSet.create,
    the watch_* subprocess, cleanup — can tell the two apart.

    Which chunks have arrived is deliberately NOT a column: it is whatever is
    in the part directory. A crash between writing a chunk and updating a
    counter would otherwise leave the DB claiming bytes the disk doesn't have
    (or vice versa), and the client would resume from the wrong offset.
    """

    class Status(models.TextChoices):
        UPLOADING = "uploading", "Uploading"
        COMPLETE = "complete", "Complete"

    # 5 MiB. Small enough that one lost chunk costs a second or two to redo and
    # no single request outlives a typical 30-60s proxy/tunnel read timeout;
    # large enough that a 200 MB clip is 40 requests rather than 2000.
    CHUNK_BYTES = 5 * 1024 * 1024

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    filename = models.CharField(max_length=255)
    size = models.BigIntegerField()
    # "<name>|<size>|<lastModified>" as the browser reports it. Used for one
    # thing only: finding THIS user's unfinished upload of the same file again
    # (see UploadSessionViewSet.create). It is a convenience key, not a
    # checksum and never a filesystem path — the chunk sizes are what actually
    # police the bytes.
    fingerprint = models.CharField(max_length=200, db_index=True)
    chunk_size = models.IntegerField(default=CHUNK_BYTES)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.UPLOADING)
    # Set by complete(): the staged clip's handle under MEDIA_ROOT/uploads.
    staged_token = models.CharField(max_length=300, blank=True)
    created_by = models.ForeignKey(User, on_delete=models.CASCADE, related_name="upload_sessions")
    created_at = models.DateTimeField(auto_now_add=True)
    # Bumped by every accepted chunk, so an upload someone walked away from can
    # be told from one that is still moving (see _purge_stale_uploads).
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-updated_at"]

    def __str__(self):
        return f"upload {self.id} ({self.filename}, {self.status})"

    @property
    def total_chunks(self):
        return max(1, -(-self.size // self.chunk_size))  # ceil division

    def chunk_length(self, index):
        """Exactly how many bytes chunk `index` must carry. Every chunk but the
        last is full-sized; checking against this is what stops a client from
        quietly writing a clip bigger (or smaller) than the size it declared."""
        if index == self.total_chunks - 1:
            return self.size - self.chunk_size * index
        return self.chunk_size

    @property
    def part_dir(self):
        return settings.MEDIA_ROOT / "uploads" / "partial" / str(self.id)

    def part_path(self, index):
        return self.part_dir / f"{index}.part"

    def received_indices(self):
        """Indices whose part file is on disk AT ITS FULL EXPECTED LENGTH. A
        short part is a chunk request that died mid-write, so it is reported as
        missing and simply sent again."""
        try:
            names = os.listdir(self.part_dir)
        except OSError:
            return []
        found = []
        for name in names:
            stem, _, ext = name.partition(".")
            if ext != "part" or not stem.isdigit():
                continue
            index = int(stem)
            if index >= self.total_chunks:
                continue
            try:
                if self.part_path(index).stat().st_size == self.chunk_length(index):
                    found.append(index)
            except OSError:
                continue
        return sorted(found)

    def received_bytes(self):
        return sum(self.chunk_length(i) for i in self.received_indices())


class SystemSettings(models.Model):
    parking_enabled = models.BooleanField(default=True)
    # YOLO detection confidence as a 0-100 percent (watch_parking divides by 100).
    parking_confidence = models.PositiveSmallIntegerField(default=35)
    # Seconds a vehicle must stay put before it counts as illegally parked.
    parking_dwell = models.PositiveSmallIntegerField(default=60)
    # Pixels a vehicle may drift and still count as "stationary" (resets the
    # dwell timer if exceeded, so a car merely driving through never alerts).
    parking_move_tolerance = models.PositiveSmallIntegerField(default=40)
    # Save the one flagged vehicle's crop (the "Flagged vehicle" icon beside
    # Object confidence) as its own evidence file. ON by default. Same
    # reasoning as disposal_object_crop_enabled: the only real cost is one
    # small extra JPEG write at the exact moment an alert is already being
    # filed -- never per frame -- so this is a plain off-switch for ruling it
    # out, not because it is expected to matter.
    parking_flagged_vehicle_enabled = models.BooleanField(default=True)

    smoking_enabled = models.BooleanField(default=True)
    # Detection confidence as a 0-100 percent (watch_smoking divides by 100).
    # The custom smoking model scores genuine cigarette/smoking matches lower
    # than a percentage intuition (~0.3-0.9), so this default is calibrated to
    # that scale rather than a generic "high-confidence" bar.
    smoking_confidence = models.PositiveSmallIntegerField(default=30)
    # Seconds smoking must be seen continuously before it counts as a violation
    # (filters one-frame false positives). Smoking is transient, so this is
    # short compared to the parking dwell.
    smoking_dwell = models.PositiveSmallIntegerField(default=3)

    thief_enabled = models.BooleanField(default=True)
    # Detection confidence as a 0-100 percent (watch_thief divides by 100).
    # Like the smoking model, the custom thief model scores genuine matches on
    # the raw YOLO scale (~0.3-0.9), so this is calibrated to that, not a
    # "high-confidence percent" intuition.
    thief_confidence = models.PositiveSmallIntegerField(default=30)
    # Seconds a knife/robbery detection must persist before alerting
    # (filters one-frame false positives). Kept short: unlike parking, an armed
    # robbery should alert fast.
    thief_dwell = models.PositiveSmallIntegerField(default=3)

    drinking_enabled = models.BooleanField(default=True)
    # Detection confidence as a 0-100 percent (watch_drinking divides by 100).
    # Same raw-YOLO scale as the smoking/thief models, not a "percent sure" bar.
    drinking_confidence = models.PositiveSmallIntegerField(default=35)
    # Seconds a bottle must stay with a person before it counts as public
    # drinking. Longer than smoking's: a bottle is frequently present without
    # being consumed (carried home, on a table, held by a bystander), so the
    # dwell is doing more work here than it does for a cigarette.
    drinking_dwell = models.PositiveSmallIntegerField(default=8)
    # Public-drinking ordinances are usually scoped by hour, the way curfew is.
    # Off by default so enabling the detector doesn't silently stop alerting
    # during the day; turn it on and set the window to match the local ordinance.
    # Kept as a hard gate for operators who need one, but it is OFF by default
    # and the scoring model no longer depends on it: the time band is now a
    # SCORED CUE worth scoring.DRINKING_WEIGHTS["time_band"], so drinking
    # outside the window loses points instead of being silently dropped.
    drinking_hours_enabled = models.BooleanField(default=False)
    # 16:00-24:00, the high band from Omamalin (2022) and the Thai/W. Australia
    # ED series — tagay is an afternoon-into-evening activity. The previous
    # 22:00-05:00 was copied from the curfew window and matched no source.
    drinking_start = models.TimeField(default=time(16, 0))
    drinking_end = models.TimeField(default=time(0, 0))

    # Gathering ("inuman") detection: a second, independent path to an alert
    # alongside the per-person one above. Near the camera an individual's
    # bottle is verifiable on its own; at range it isn't, but a sustained
    # gathering still is — so this scales the evidence standard with what the
    # camera can actually establish, instead of one fixed per-person rule.
    drinking_min_group = models.PositiveSmallIntegerField(default=2)
    # 60s (1 minute), the lowest the API accepts (spec_settings.LIMITS). It was 600s (10 minutes, the low end of the
    # 10-15 minute range implied by Omamalin's (2022) 3-5 hour tagay sessions), lowered so a gathering earns its
    # duration points on shorter footage and sooner on the live camera. The trade-off: a group that merely stands
    # together for a minute now counts as "stayed", so the Bottle gate and the stationary check carry more of the load.
    # Sub-minute test clips still cannot complete a gathering.
    drinking_group_duration = models.PositiveSmallIntegerField(default=60)
    # Leave riders (a person's box on a detected motorcycle) and people walking past out of group formation, so a
    # passer-by is not counted as a member of a gathering. Causal and cheap; thresholds are the PASSERBY_* constants in
    # vision/tracking.py. Off restores the previous behaviour (anyone near a member joins the cluster).
    drinking_passerby_filter = models.BooleanField(default=True)

    # A bottle merely HELD (not raised to the mouth, or no face resolvable to
    # check) still counts as evidence, but only after this much longer than
    # drinking_dwell (which now means the AT-MOUTH requirement specifically —
    # see watch_drinking._dwell_for). Replaces the old fixed 2x-of-dwell
    # scaling: possession alone is much weaker evidence of ACTUAL drinking
    # than a raised bottle is, so it needs its own, independently-tunable
    # bar rather than being pegged to whatever drinking_dwell happens to be.
    drinking_held_dwell = models.PositiveSmallIntegerField(default=24)
    # A gathering's bottle evidence (Cluster.evidence) must have been seen
    # within this many seconds, or it no longer counts — a cluster must not
    # stay armed indefinitely on one old sighting (Phase B3). Kept short:
    # null-footage calibration produced Bottle false positives up to 0.87
    # confidence, so a long eligibility window per spurious detection would
    # just reintroduce the sticky-evidence problem this exists to close.
    # Raise it in Settings if real gatherings start getting missed between
    # bottle sightings.
    drinking_evidence_max_age = models.PositiveSmallIntegerField(default=12)
    # Distance from the mouth, in FACE WIDTHS, within which a bottle counts
    # as raised (watch_drinking._posture). Larger than smoking's equivalent:
    # a bottle is held further from the face and is a much larger object.
    drinking_mouth_proximity = models.FloatField(default=3.0)
    # Radius (as a fraction of person-box height) within which a later alert
    # is considered "the same spot" for cooldown purposes, regardless of
    # which track id it came from (watch_drinking._cooldown_blocks) — keeps
    # the cooldown pinned to a place in the frame instead of a track id that
    # can churn.
    drinking_cooldown_center_dist = models.FloatField(default=1.5)

    disposal_enabled = models.BooleanField(default=True)
    # Zero-shot confirmation confidence as a 0-100 percent (watch_disposal
    # divides by 100). Much lower than the other detectors' floors on purpose:
    # the bag check is OPEN-VOCABULARY (YOLO-World), which spreads probability
    # across the whole prompt set, so a correct "sack" commonly scores ~0.2.
    # The real filter is that garbage must outscore every reject class, not
    # that it clears a high bar -- see core/vision/disposal.confirm.
    #
    # It DOES gate the Alert: garbage under this scores Possible / "Weak
    # match" and writes no row. That is deliberate -- it is the one control
    # that trades recall for precision, and an operator drowning in false
    # positives has nothing else to turn. The cost is real and worth stating:
    # an open-vocab head spreads probability across 20 prompts, so a correct
    # bag across the street lands near 0.10 and will NOT alert at 15. Raising
    # this buys precision by losing distant objects; lowering it does the
    # reverse. Below core/vision/disposal.WEAK_PREDICT_CONF nothing can alert
    # at all -- the model's own NMS discards the box first.
    disposal_confidence = models.PositiveSmallIntegerField(default=15)
    # Seconds an object must sit STILL before the bag check runs at all. This
    # is the rule that makes it "disposal" rather than "a bag exists": rubbish
    # being carried past the camera never stops, so it never qualifies.
    #
    # Was 2, which is barely longer than the fast background model takes to
    # forget anything at all, so night-time transients -- a headlight wash, a
    # reflection off wet tarmac, a shadow crossing a shutter -- cleared it
    # before they had faded and the bag check was being asked about nothing.
    # See core/vision/disposal.STATIC_SECONDS.
    disposal_static_seconds = models.PositiveSmallIntegerField(default=12)
    # Seconds before the same SPOT may alert again. Place-keyed rather than
    # track-keyed, because a static-blob candidate is dropped after a couple of
    # unseen seconds and its replacement starts with a clean timer -- the same
    # identity-churn hole that D4 closes for the shared rule layer.
    disposal_cooldown = models.PositiveSmallIntegerField(default=120)
    # Radius in pixels (at the 960-wide processing frame) that counts as "the
    # same spot" for the cooldown above. The companion to
    # drinking_cooldown_center_dist: the seconds were already tunable while the
    # distance they applied over was not, so a camera looking down a long
    # street could not widen it.
    disposal_cooldown_dist = models.PositiveSmallIntegerField(default=30)
    # --- what counts as an object at all (stage 1) -------------------------
    # Size bounds as a PERCENT of the frame. These are the two that decide how
    # much stage 1 raises in the first place, and on a 4MP frame the defaults
    # are generous: 0.08% of a 960x540 processing frame is about a 20x20px
    # blob, which is well inside compression-artifact and sensor-noise
    # territory at night. Raising the floor is the cheapest way to quiet a
    # camera that reports hundreds of candidates an hour.
    #
    # The ceiling earns its place too: without it a cloud crossing the sun
    # re-lights the whole scene and arrives as one frame-sized "object".
    #
    # Stored as percent because that is what the dashboard shows;
    # watch_disposal divides by 100 for the fractions core/vision/disposal.py
    # works in.
    # Ignore anything sitting inside a detected person or vehicle. ON by
    # default: measured on real footage, people and cars were 62% of
    # everything the bag check had to reject, because stage 1 asks "did it
    # arrive and stop moving?" and a person who stands still answers yes.
    # Costs one extra stock-yolov8n pass a second (no new weights). Turn it
    # off only on a view with no people or traffic, where it is pure cost.
    disposal_ignore_movers = models.BooleanField(default=True)
    disposal_min_area = models.FloatField(default=0.08)
    disposal_max_area = models.FloatField(default=8.0)
    # Seconds of empty scene learned before anything is detected. Longer is
    # steadier on a busy or windy view; anything already lying there when the
    # run starts is learned as background and never alerts, so this is also
    # how long that blind window lasts.
    disposal_warmup_seconds = models.PositiveSmallIntegerField(default=5)
    # Seconds before a REJECTED candidate is offered to the bag check again.
    # Stage 2 sees one crop at one instant, so a bag half-occluded by a
    # passer-by deserves another look -- but every recheck costs a model pass.
    disposal_recheck_seconds = models.PositiveSmallIntegerField(default=10)
    # OFF stops offering a rejected candidate to stage 2 ever again, once it
    # has been checked the one time static_seconds already earned it. A
    # candidate still ages out on its own (candidate_grace / pin_max_seconds),
    # so this cannot leave anything stuck -- it only trades "a half-occluded
    # bag gets a second look" for fewer model passes on recurring look-alikes.
    disposal_recheck_enabled = models.BooleanField(default=True)
    # Seconds between re-asking a PINNED candidate (one stage 1 can no longer
    # see, so stage 2's periodic "is it still there?" is the only thing
    # tracking it) whether it is still present. Exposed because this, not
    # disposal_recheck_seconds, is what fires for as long as a confirmed bag
    # sits through an owner-hold or the collection window.
    disposal_presence_recheck_seconds = models.PositiveSmallIntegerField(default=15)
    # OFF stops re-asking after the one check a pin always gets the moment it
    # is raised (see Candidate.due_for_presence). A bag's status then simply
    # stops updating early and rides out its pin on pin_max_seconds's own cap
    # instead of being re-confirmed every interval -- it does not hang forever,
    # it just stops noticing "picked up" early.
    disposal_presence_recheck_enabled = models.BooleanField(default=True)
    # --- owner proximity (the abandoned-object rule) -----------------------
    # Radius in pixels (at the 960-wide processing frame) within which a person
    # counts as standing OVER a newly appeared object, and so as its owner.
    # Only people detected at the moment it appeared are ever owners; anyone
    # who walks past later is a passer-by and does not hold the alert.
    disposal_owner_radius = models.PositiveSmallIntegerField(default=80)
    # Seconds the owner must have been away before the bag check runs at all.
    # This is what separates "a sack is on the pavement" from "a sack was LEFT
    # on the pavement" -- a vendor standing over their own goods is not
    # dumping, and alerting on them is the complaint this rule answers.
    disposal_owner_away_seconds = models.PositiveSmallIntegerField(default=3)
    # ... but never wait longer than this in total. A vendor who never leaves
    # the pavement would otherwise suppress the alert for a whole shift, and at
    # that point the rubbish is still dumped rubbish. Measured from when the
    # object appeared, not from when the owner was last seen.
    disposal_owner_max_hold = models.PositiveSmallIntegerField(default=3)
    # Person-detection floor for the suspect crop, as a 0-100 percent. LOWER
    # than the mover filter's on purpose: a missed suspect costs an evidence
    # photo, while a wrong one costs nothing the reviewer cannot see for
    # themselves -- the crop is shown for identification, never acted on.
    disposal_suspect_confidence = models.PositiveSmallIntegerField(default=25)
    # Save the crop handed to the zero-shot bag check (the "What the model
    # saw" icon beside Object confidence) as its own evidence file. ON by
    # default. The only real cost is one small extra JPEG write at the exact
    # moment an alert is already being filed or escalated -- never per frame,
    # never per recheck -- so this exists as a plain off-switch for an
    # operator who wants to rule it out anyway, not because it is expected to
    # matter.
    disposal_object_crop_enabled = models.BooleanField(default=True)
    # --- waste-collection window -------------------------------------------
    # Barangay Tetuan only lets garbage be set out from 04:00 to 07:00, Monday
    # to Saturday (no collection on Sunday). A bag put out INSIDE this window
    # is allowed, so watch_disposal stores it at Monitoring -- no notification
    # -- and re-checks it when the window closes; outside it, or on a day not
    # listed, disposal behaves exactly as before. Days are a comma list with
    # Monday = 0 ... Sunday = 6. The window may not span midnight (start < end).
    disposal_collection_enabled = models.BooleanField(default=True)
    disposal_collection_start = models.TimeField(default=time(4, 0))
    disposal_collection_end = models.TimeField(default=time(7, 0))
    disposal_collection_days = models.CharField(max_length=13, default="0,1,2,3,4,5")

    # --- VLM verification ---------------------------------------------------
    # Second-stage vision-language check on the evidence crop at alert time
    # (core/vision/ai_checker.py).
    #
    # ON by default, because the safe behaviour is already the DEFAULT one: with
    # no credentials configured, build_verifier hands back an inert verifier and
    # every detector runs exactly as it did before. So "enabled" here means "use
    # it if it is usable", not "require it" — a fresh install with no API key
    # behaves identically to having this switched off, and a deployment that
    # adds a key gets verification on the next run with no settings visit.
    #
    # Set it to False to keep the VLM off even when a key IS present — for a
    # metered connection, a privacy constraint, or an ablation run.
    #
    # It raises PRECISION, not recall — it only ever sees crops the detectors
    # already produced, so it cannot find a violation YOLO missed. What it buys
    # is the context geometry can't see (is this inuman or a family lunch? a
    # holdup or a fish vendor?) and a readable reason on the alert card.
    vlm_enabled = models.BooleanField(default=True)
    # FAR 2x2: the detector reads the frame as four tiles plus the whole, which
    # is what finds a cigarette or a knife from the motor building across the
    # road, and costs roughly five forward passes a frame (about 0.8 fps here).
    # Close in -- the school -- the objects are large enough for one pass, so
    # turning it off buys several times the frame rate. Read when the live
    # detector LAUNCHES (monitor._launch passes --fast), so saving it restarts it.
    far_mode = models.BooleanField(default=True)
    # Where the local Ollama server listens. v3 §8 runs the checker on this
    # machine, so there is no API key and no outbound request -- what used to
    # be "is the credential valid" is now "is the server up and is the model
    # pulled", which build_verifier checks once at startup.
    #
    # Read `resolved_vlm_endpoint`, not this field: a VLM_ENDPOINT in the
    # environment overrides it, because this row is shared by every machine
    # pointed at the database and they do not agree on where Ollama is.
    vlm_endpoint = models.CharField(max_length=200,
                                    default="http://localhost:11434")
    # Held as a setting because model ids turn over far faster than this code
    # will. If a run reports the model as not found, change it here.
    vlm_model = models.CharField(max_length=60, default="qwen3-vl:2b-instruct")
    # Seconds before a call is abandoned and treated as unavailable. The alert
    # is published either way; this only bounds how long it waits.
    # A local 4B model on CPU is slower than a cloud call, and the alert path
    # can afford to wait -- the frame loop has already moved on.
    vlm_timeout = models.PositiveSmallIntegerField(default=120)

    # --- per-call cost (the only knobs that matter on CPU-only hardware) -----
    # A vision call's wall clock is dominated by PREFILL: every image becomes
    # hundreds of visual tokens that must all be processed before the first
    # word is generated. With a GPU this is seconds and the defaults are right.
    # Without one -- a 15W laptop chip, no CUDA -- the same call can take
    # minutes, and these two fields are how it is brought back into range.
    #
    # They trade accuracy for speed honestly, and the trade should be reported:
    # fewer images means the motion questions (hand_to_mouth_activity compares
    # frames) have less to compare, and a smaller edge means small objects are
    # harder to see. Measure with detection_sandbox/ai_checker_bench.py rather
    # than guessing which setting your hardware needs.
    #
    # Frames sent per call: vlm_frames crops (spec: 8-12). Each costs ~1,100 tokens.
    vlm_frames = models.PositiveSmallIntegerField(default=8)
    # Longest edge of each image in pixels. Visual tokens grow with AREA, so
    # 1024 -> 512 is roughly a 4x cut in prefill work.
    vlm_max_edge = models.PositiveSmallIntegerField(default=640)
    # Run the checker WITHOUT making the alert wait for it (spec 6: "Async:
    # never block the video loop").
    #
    # Inline, the checker's latency is the frame loop's latency -- fine at a few
    # seconds on a GPU, unusable at minutes on CPU, which is why the only option
    # on slow hardware was to switch it off entirely.
    #
    # Asynchronous, the alert publishes immediately on the system indicators and
    # the context is attached whenever the answer arrives. Slow stops being a
    # reason not to run the checker; it just means the context lands later.
    #
    # The cost is that a late answer cannot be scored: the alert has already
    # been filed and possibly dispatched against, and silently moving its number
    # minutes afterwards would mean two people looking at the same event saw
    # different scores with nothing on screen to explain it. The context is
    # additive, and the card marks an ordinary-activity reading plainly.
    #
    # Default ON, because an alert that arrives now with context later beats an
    # alert that arrives minutes late, and beats no checker at all.
    vlm_async = models.BooleanField(default=True)

    # --- indicator timings / conditions (scoring spec v6; core/vision/spec_settings.py) -----
    # Only timings and conditions are adjustable. The points per indicator and the 55 / 75
    # cutoffs are fixed by the spec and are NOT settings. "Reset to spec defaults" restores
    # these per violation. The active values are logged with every alert (cues["settings"]).
    #
    # How long an object must be seen before the event starts as Monitoring (about 2 s in the
    # spec). Mapped onto the momentum object cue's ON threshold.
    object_confirm_seconds = models.FloatField(default=2.0)
    # Smoking: this many hand-to-mouth puffs within the window earn the repeated-puff-pattern
    # indicator (and open the puff-only path when no item is detected).
    # How long a behaviour that comes and goes frame to frame (a hand raised to the mouth, a bottle at
    # the lips) still counts after it was last seen. Without it the status flickers between
    # Possible and Likely several times a second. Refreshed each time the behaviour is seen again.
    cue_hold_seconds = models.FloatField(default=5.0)
    # A Monitoring event that lasted less than this and never rose to Possible is dropped (a vehicle
    # or rider flashing past). It does not count the object confirmation time.
    monitoring_min_seconds = models.FloatField(default=3.0)
    smoking_puff_count = models.PositiveSmallIntegerField(default=3)
    smoking_puff_window_minutes = models.FloatField(default=5.0)
    # Holdup: how long someone must linger before the "loitering first" indicator counts, and
    # how close the second person must be to the knife holder (in holder heights).
    holdup_loiter_seconds = models.PositiveSmallIntegerField(default=20)
    holdup_near_person_heights = models.FloatField(default=1.75)
    # AI checker model for holdup checks. The 2B model misread the real holdup clip; the 4B
    # got it right but is slower and does not fit in GPU memory beside the 2B, so Ollama
    # swaps models (the AI card for a holdup appears later; detection is not blocked).
    # Blank = use vlm_model.
    vlm_model_holdup = models.CharField(max_length=60, default="qwen3-vl:4b-instruct", blank=True)

    # Testing tools (admin only): Run Detection in the sidebar, and Upload Video / History on
    # Live Feeds. OFF by default so normal operation never shows them.
    show_testing_tools = models.BooleanField(default=False)
    # Start live detection on the camera by itself when LookOut (the web server) starts.
    auto_start_detection = models.BooleanField(default=False)

    alert_cooldown = models.PositiveSmallIntegerField(default=120)
    # How long alert evidence (images and clips) is kept before
    # `manage.py purge_old_evidence` may delete it. Supports RA 10173 storage
    # limitation: footage of identifiable people is not kept longer than needed.
    evidence_retention_days = models.PositiveSmallIntegerField(default=30)
    # Master switch for the scheduled purge (`purge_old_evidence --auto`). OFF by
    # default and never turned on by code: an operator enables it deliberately,
    # because the purge deletes files.
    evidence_auto_purge = models.BooleanField(default=False)

    # --- the continuous tape (core/recording.py) ----------------------------
    # Everything the camera sees, kept as dated MP4 segments, so the question
    # "what happened at about four o'clock on Tuesday" has an answer that a
    # folder of twenty-second violation clips cannot give.
    #
    # ON by default, unlike the two switches above it. Those are opt-in because
    # turning them on SPENDS something outward (billed messages) or destroys
    # evidence; this one is what an operator installing cameras already assumes
    # is happening, and a system that silently kept no footage until somebody
    # found the setting would be discovered the week it was first needed.
    recording_enabled = models.BooleanField(default=True)
    # "clip" re-encodes to exactly the evidence clips' ladder (1280 wide, CRF
    # 28) so the tape and the clips are the same picture. "source" copies the
    # camera's own H.264 untouched -- full resolution and no CPU at all, at
    # roughly four times the disk -- for a detection PC that cannot afford to
    # encode video all day beside three detectors and the VLM.
    recording_mode = models.CharField(max_length=10, default="clip",
                                      choices=[("clip", "Processed"),
                                               ("source", "Normal"),
                                               ("both", "Both")])
    # How long each file covers. The open segment is the only part of the tape
    # that cannot be played yet (an MP4 is not playable until its moov atom is
    # written at close), so this is also how far behind "now" the archive ends.
    recording_segment_minutes = models.PositiveSmallIntegerField(default=10)
    # The ring buffer's two bounds; whichever is reached first wins. Deleting
    # the oldest footage is not optional here and has no master switch, because
    # the alternative is not "footage is kept" but "the disk fills and
    # recording stops" -- see core/recording.sweep.
    recording_retention_days = models.PositiveSmallIntegerField(default=30)
    recording_max_gb = models.PositiveSmallIntegerField(default=50)
    # Burn the date and time into the picture, as the evidence clips do, so a
    # segment copied onto a USB stick still carries its own time once the
    # filename is gone. Ignored in "source" mode: drawing on the frames means
    # decoding and re-encoding them, which is the cost that mode exists to
    # avoid.
    recording_timestamp = models.BooleanField(default=True)

    # Master switch for text notification, system-wide.
    #
    # This is NOT the removed `sms_alerts` column, and not a per-person
    # preference either: who gets texted is `User.sms_alerts`, set per account.
    # This gates all of it at once, so an admin can stop every message —
    # credits exhausted, a detector misfiring at 2am, a provider outage —
    # without clearing anybody's number or their choice to be reached.
    #
    # OFF by default, like evidence_auto_purge above and for the same reason:
    # a switch whose consequence is outbound and billed should be turned on
    # deliberately, never inherited by a fresh install.
    sms_alerts_enabled = models.BooleanField(default=False)

    # Whether dispatchers may switch the head blur off on evidence clips
    # (core/vision/privacy.py). OFF by default: a dispatcher always sees the
    # blurred clip, and only an administrator can see the unblurred original.
    # Turning this on lets dispatcher (and "both") accounts use the same
    # Blur on/off control the administrator has -- officers never can.
    dispatcher_blur_toggle = models.BooleanField(default=False)

    # Where the half-hourly digest counted up to last time (core/sms.py's
    # `send_digest`). "30 new detected violations" means alerts filed AFTER
    # this moment, so the count is a watermark rather than a fixed 30-minute
    # window -- a digest run that was skipped (the PC was off, the loop was
    # restarted) reports what it missed on the next run instead of losing it.
    #
    # Null on a fresh install, which the first run treats as "one interval ago"
    # rather than "everything ever": the first digest after switching this on
    # must not text somebody a count of every violation in the database.
    sms_digest_sent_at = models.DateTimeField(null=True, blank=True)

    updated_at = models.DateTimeField(auto_now=True)

    @property
    def resolved_vlm_endpoint(self):
        """Where to reach Ollama: VLM_ENDPOINT from the environment if set,
        else the stored setting.

        The environment wins here, unlike Camera.resolved_stream_url. This is a
        singleton row shared by the edge PC and any hosted API; one stored
        value cannot describe both, since each reaches Ollama at a different
        address. The environment is the only per-machine input available.
        """
        return (getattr(settings, "VLM_ENDPOINT", "") or self.vlm_endpoint)

    class Meta:
        verbose_name = "System settings"
        verbose_name_plural = "System settings"

    @classmethod
    def load(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj

    def __str__(self):
        return "System settings"


class AssignmentNotice(models.Model):
    """One officer was assigned one alert, and whether a text has said so yet.

    This exists because `Alert.officers_assigned` is a plain many-to-many with
    no through model, so the database records THAT an officer is assigned and
    never WHEN. The half-hourly digest has to say "you have 5 new assigned
    violations", and there is no way to ask the M2M which of them are new.

    Using the alert's own `created_at` instead was the alternative and is
    wrong: assignment usually follows detection within minutes, but an officer
    working through a backlog gets handed alerts filed hours earlier, and those
    assignments would never be counted at all.

    It is a LOG, not a queue. Nothing here is retried and nothing here is
    authoritative -- the 4-second poll of /alerts/ remains the source of truth
    for what an officer is assigned, exactly as it is for push and for the
    instant texts. A row's only job is to be counted once.

    Only NON-URGENT assignments are recorded (see sms.URGENT_TYPE_CODES): a
    holdup or an obstruction texts the officer the moment it is assigned, so
    there is nothing for a digest to add half an hour later.
    """

    officer = models.ForeignKey(
        "Officer", on_delete=models.CASCADE, related_name="assignment_notices")
    alert = models.ForeignKey(
        "Alert", on_delete=models.CASCADE, related_name="assignment_notices")
    created_at = models.DateTimeField(auto_now_add=True)
    # When a digest counted this row. Null means "not yet told".
    #
    # Marking the row rather than filtering on a time window is what makes a
    # missed run recoverable: a digest reports everything still unmarked, so a
    # half hour the loop was not running is reported late instead of silently
    # dropped. It is also what stops the same assignment being counted twice.
    texted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        # One row per officer per alert. A dispatcher who removes an officer
        # and adds them back has not given them a second violation to attend.
        constraints = [
            models.UniqueConstraint(
                fields=["officer", "alert"], name="unique_assignment_notice"),
        ]
        indexes = [
            # The digest's only query: unmarked rows, by officer.
            models.Index(fields=["officer", "texted_at"]),
        ]

    def __str__(self):
        return f"{self.officer} <- {self.alert} ({'texted' if self.texted_at else 'pending'})"


class DevicePushToken(models.Model):
    """One phone's address for push notifications.

    A MODEL rather than a column on User, for two reasons. An account can be
    signed in on more than one device (a phone and a spare handset), and the
    token identifies the INSTALL, not the person -- reinstalling the app, or
    restoring it onto a new handset, produces a new token for the same account
    while the old one keeps existing until Expo says otherwise.

    `token` is unique and is the identity of the row: the same install
    re-registering must update who it belongs to, not file a second row. That
    matters on a shared handset, where the next officer to sign in has to take
    the token over or they would both be notified of each other's assignments.

    Nothing here is a secret -- an Expo push token lets its holder send a
    notification to the device, not read anything from it -- but a stale one is
    a privacy problem, which is why sign-out deletes the row rather than
    waiting for Expo to report it dead.
    """

    class Platform(models.TextChoices):
        ANDROID = "android", "Android"
        IOS = "ios", "iOS"

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="push_tokens",
    )
    # ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx] -- 41 chars today, with room.
    token = models.CharField(max_length=255, unique=True)
    platform = models.CharField(max_length=10, choices=Platform.choices, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    # Bumped every time the app re-registers, which it does on each launch.
    # A token that has not been seen for months belongs to an install that is
    # gone; this is what makes that visible without guessing.
    last_seen = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-last_seen"]

    def __str__(self):
        return f"{self.user} - {self.token[:24]}…"
