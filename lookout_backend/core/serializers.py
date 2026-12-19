from rest_framework import serializers

from .models import (
    Alert,
    Camera,
    Citation,
    DetectionJob,
    Officer,
    SystemSettings,
    UploadSession,
    User,
    ViolationType,
    Violator,
    Zone,
    normalize_ph_mobile,
)


class PhoneNumberField(serializers.CharField):
    """A Philippine mobile number, accepted in whatever spelling it arrives in.

    Normalising in the FIELD rather than in each view means every route that
    takes a number -- an admin editing personnel, a user editing their own
    profile, registration -- stores the identical E.164 string, and a typo is
    rejected once, with the same message, wherever it is typed.
    """

    def __init__(self, **kwargs):
        kwargs.setdefault("required", False)
        kwargs.setdefault("allow_blank", True)
        kwargs.setdefault("max_length", 30)
        super().__init__(**kwargs)

    def to_internal_value(self, data):
        try:
            return normalize_ph_mobile(super().to_internal_value(data))
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from exc


class UserSerializer(serializers.ModelSerializer):
    """The caller's own account -- /auth/me/, GET and PATCH.

    `phone`, `sms_alerts` and `username` are writable. `role` is NOT, and must
    never be: an admin grants a role, and an account that could rewrite its own
    would be granting itself one.

    `email` is not writable HERE either, but for a different reason -- it is
    the address a password reset is sent to, so letting a live session repoint
    it turns a borrowed session into a permanent takeover. It is changed
    through /auth/change-email/, which first proves the new address receives
    mail. See those views.
    """

    officer_id = serializers.SerializerMethodField()
    phone = PhoneNumberField()

    class Meta:
        model = User
        fields = [
            "id", "username", "display_name", "role", "email", "must_change_password",
            "officer_id", "phone", "sms_alerts",
        ]
        read_only_fields = ["display_name", "role", "email", "must_change_password"]

    def validate_username(self, value):
        """Unique, case-insensitively, and not blank.

        The model already has unique=True, so this exists to turn a database
        IntegrityError into a field error the form can show. Compared
        case-insensitively because "Admin" and "admin" being different logins
        is a trap rather than a feature.
        """
        value = (value or "").strip()
        if not value:
            raise serializers.ValidationError("Username cannot be empty.")
        taken = User.objects.filter(username__iexact=value)
        if self.instance is not None:
            taken = taken.exclude(pk=self.instance.pk)
        if taken.exists():
            raise serializers.ValidationError("That username is already taken.")
        return value

    def get_officer_id(self, obj):
        officer = getattr(obj, "officer_profile", None)
        return officer.id if officer else None

    def update(self, instance, validated_data):
        # set_account_phone, not a plain assignment: it normalises and carries
        # the number onto the officer row, which a bare setattr would leave
        # showing the old one on the personnel roster.
        if "phone" in validated_data:
            instance.set_account_phone(validated_data.pop("phone"))
        return super().update(instance, validated_data)


class DispatcherSerializer(serializers.ModelSerializer):
    """A dispatcher account as the admin's Personnel page sees it.

    Writable through DispatcherViewSet's PATCH, so the list is deliberately
    narrow: contact details only. `username` and `role` are an account's
    identity and who it may act as -- changing either is not an edit to a
    contact number and does not belong on this route.
    """

    phone = PhoneNumberField()

    class Meta:
        model = User
        fields = ["id", "username", "display_name", "email", "role", "phone", "sms_alerts"]
        read_only_fields = ["username", "role"]

    def update(self, instance, validated_data):
        if "phone" in validated_data:
            instance.set_account_phone(validated_data.pop("phone"))
        return super().update(instance, validated_data)


class ZoneSerializer(serializers.ModelSerializer):
    class Meta:
        model = Zone
        fields = ["id", "name"]


class ViolationTypeSerializer(serializers.ModelSerializer):
    class Meta:
        model = ViolationType
        fields = ["id", "code", "label", "color", "icon"]


class CameraSerializer(serializers.ModelSerializer):
    zone = serializers.SlugRelatedField(slug_field="name", queryset=Zone.objects.all())
    # `is_live` tells the dashboard to poll the snapshot endpoint instead of the
    # static image_url. It follows `resolved_stream_url`, so it is also true for
    # a camera whose URL comes from STREAM_URL in the .env rather than the row.
    # The raw stream_url (which holds credentials) is never serialized — it is
    # write-only, so an admin can set it but it never leaves the server in a
    # response.
    is_live = serializers.BooleanField(read_only=True)
    stream_url = serializers.CharField(write_only=True, required=False, allow_blank=True)

    class Meta:
        model = Camera
        fields = [
            "id", "code", "name", "zone", "address", "status",
            "image_url", "is_live", "stream_url",
            "edges", "edges_width", "edges_height",
            "obstruction_pct", "obstruction_minutes",
        ]


class OfficerSerializer(serializers.ModelSerializer):
    email = serializers.SerializerMethodField()
    username = serializers.SerializerMethodField()
    phone = PhoneNumberField()
    # Reads the derived Officer.sms_alerts property (the account's switch);
    # writes are intercepted in update() and applied to the account, because
    # the property has no setter and the officer row is not where it lives.
    sms_alerts = serializers.BooleanField(required=False)

    class Meta:
        model = Officer
        fields = [
            "id", "code", "name", "badge", "status", "location",
            "phone", "sms_alerts", "shift", "joined_date", "email", "username",
        ]

    def get_email(self, obj):
        return obj.user.email if obj.user_id else ""

    def get_username(self, obj):
        return obj.user.username if obj.user_id else ""

    def update(self, instance, validated_data):
        """Routes the two account-level fields to the account.

        Both are popped BEFORE the ordinary update: `sms_alerts` is not a
        column on this model, and `phone` has to be written by
        set_account_phone so the user row and this one stay equal.
        """
        phone = validated_data.pop("phone", None)
        sms_alerts = validated_data.pop("sms_alerts", None)
        officer = super().update(instance, validated_data)
        user = officer.user

        if phone is not None:
            if user is not None:
                # Mirrors back onto a second in-memory copy of this row, so the
                # response would otherwise still carry the pre-edit number.
                user.set_account_phone(phone)
                officer.refresh_from_db(fields=["phone"])
            else:
                officer.phone = phone
                officer.save(update_fields=["phone"])

        if sms_alerts is not None and user is not None:
            user.sms_alerts = sms_alerts
            user.save(update_fields=["sms_alerts"])
            # No refresh needed: `user` IS officer.user, so the property that
            # reads it already sees the new value.

        return officer


def _format_full_name(last, first, middle, suffix):
    name = f"{last}, {first}"
    if middle:
        name += f" {middle}"
    if suffix:
        name += f" {suffix}"
    return name


class ViolatorSerializer(serializers.ModelSerializer):
    full_name = serializers.SerializerMethodField()
    citation_count = serializers.SerializerMethodField()
    # Records still open (not yet settled) -- the Individuals list shows
    # "open / total" from this and the two counts together.
    open_count = serializers.SerializerMethodField()

    class Meta:
        model = Violator
        fields = [
            "id", "first_name", "middle_name", "last_name", "suffix", "full_name",
            "normalized_name", "aliases", "first_seen", "last_seen",
            "citation_count", "open_count",
        ]
        read_only_fields = ["normalized_name", "aliases", "first_seen", "last_seen"]

    def get_full_name(self, obj):
        return _format_full_name(obj.last_name, obj.first_name, obj.middle_name, obj.suffix)

    def get_citation_count(self, obj):
        # Prefer the annotation ViolatorViewSet.get_queryset adds (avoids an
        # extra query per row in list views); fall back to a live count for
        # any context that hands this serializer an un-annotated instance
        # (e.g. the merge response).
        annotated = getattr(obj, "citation_count", None)
        return annotated if annotated is not None else obj.citations.count()


def _open_count(self, obj):
    annotated = getattr(obj, "open_count", None)
    if annotated is not None:
        return annotated
    return obj.citations.filter(settlement_status=Citation.SettlementStatus.OPEN).count()


ViolatorSerializer.get_open_count = _open_count


def is_reopened(alert):
    """An alert somebody reopened that nobody has closed again."""
    if alert is None or alert.status in (Alert.Status.RESOLVED, Alert.Status.ACKNOWLEDGED):
        return False
    return any(e.get("type") == "reopened" for e in (alert.timeline or []))


class CitationSerializer(serializers.ModelSerializer):
    # Writable-optional: the client can pass an explicit id when the officer
    # picks a "did you mean" suggestion from /api/violators/search; if
    # omitted, CitationViewSet.perform_create resolves or creates one from
    # the *_entered names instead.
    violator = serializers.PrimaryKeyRelatedField(queryset=Violator.objects.all(), required=False, allow_null=True)
    violator_name = serializers.SerializerMethodField()
    officer_name = serializers.CharField(source="officer.name", read_only=True)
    violation_labels = serializers.SerializerMethodField()
    # True while the alert this citation belongs to has been REOPENED and not yet closed again:
    # the one state in which an admin may delete the citation (see CitationViewSet.destroy).
    alert_reopened = serializers.SerializerMethodField()
    # The alert's readable code (ALT-0042), so a person's records can be searched by it.
    alert_code = serializers.SerializerMethodField()
    # Web sends neither field and gets today's behaviour unchanged: resolve
    # the alert on save, no idempotency key. Mobile sends both — false while
    # more violators from the same scene are still being cited, and a
    # per-citation client_uuid so a queued retry can't double-file. See
    # CitationViewSet.perform_create for how each is used.
    resolve_alert = serializers.BooleanField(write_only=True, required=False, default=True)
    # validators=[] disables ModelSerializer's automatic UniqueValidator for
    # this field — a repeat client_uuid must reach perform_create so it can
    # return the existing citation, not fail validation before we get there.
    client_uuid = serializers.UUIDField(required=False, allow_null=True, validators=[])
    # Optional. Normalised to "+639..." so the same number written two ways is
    # one number in the history; see to_representation for who gets to read it.
    violator_phone = serializers.CharField(required=False, allow_blank=True, max_length=30)
    # Closure. Everyone sees whether a record is open or settled; the detail
    # (amount, receipt number, remarks, who, history) is admin-only, see
    # to_representation. Never writable here: only /settle/ and /reopen/ move it.
    settlement = serializers.SerializerMethodField()
    # The number on the paper ticket, typed by the officer. Optional; blank means "no ticket yet".
    ticket_id = serializers.CharField(required=False, allow_blank=True, allow_null=True, max_length=60, validators=[])

    class Meta:
        model = Citation
        fields = [
            "id", "alert", "violator", "violator_name",
            "first_name_entered", "middle_name_entered", "last_name_entered", "suffix_entered",
            "officer", "officer_name", "barangay_of_violation", "violator_barangay", "violator_phone",
            "violations", "violation_labels", "alert_reopened", "alert_code",
            "notes", "created_by", "created_at",
            "resolve_alert", "client_uuid", "settlement_status", "settlement", "ticket_id",
        ]
        read_only_fields = ["created_by", "created_at", "settlement_status"]

    def validate_ticket_id(self, value):
        from core.settlement import normalize_ticket
        cleaned = normalize_ticket(value)
        if cleaned is None:
            return None
        clash = Citation.objects.filter(ticket_id__iexact=cleaned)
        if self.instance is not None:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("That ticket number is already used.")
        return cleaned

    def get_settlement(self, obj):
        request = self.context.get("request")
        user = getattr(request, "user", None)
        is_admin = bool(user and user.is_authenticated and user.role == User.Role.ADMIN)
        out = {"status": obj.settlement_status}
        if not is_admin:
            return out
        def num(v):
            return None if v is None else float(v)
        out.update({
            "method": obj.settlement_method,
            "method_label": obj.get_settlement_method_display() if obj.settlement_method else "",
            "amount": num(obj.settlement_amount),
            "or_number": obj.settlement_or_number,
            "hours": num(obj.settlement_hours),
            "remarks": obj.settlement_remarks,
            "area_cleaned": obj.settlement_area_cleaned or None,
            "has_evidence": bool(obj.settlement_evidence),
            "has_proof": bool(obj.settlement_proof),
            "settled_by_name": (obj.settled_by.display_name or obj.settled_by.username if obj.settled_by_id else ""),
            "settled_at": obj.settled_at,
            "events": [
                {"id": e.id, "action": e.action, "at": e.at, "reason": e.reason,
                 "by_name": ((e.by.display_name or e.by.username) if e.by_id else ""),
                 "snapshot": {k: v for k, v in (e.snapshot or {}).items() if k not in ("proof", "evidence", "ticket_photo")},
                 "has_proof": bool((e.snapshot or {}).get("proof")),
                 "has_evidence": bool((e.snapshot or {}).get("evidence"))}
                for e in obj.settlement_events.select_related("by").all()
            ],
        })
        return out

    def get_alert_code(self, obj):
        return obj.alert.code if obj.alert_id else None

    def get_alert_reopened(self, obj):
        return is_reopened(obj.alert)

    def validate_violator_phone(self, value):
        try:
            return normalize_ph_mobile(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc))

    def to_representation(self, instance):
        """A violator's phone number is personal data: administrators read it,
        and so does the officer who entered it (their own edit form has to show
        what they typed). Everyone else gets the citation without it."""
        data = super().to_representation(instance)
        request = self.context.get("request")
        user = getattr(request, "user", None)
        allowed = bool(user and user.is_authenticated and (
            user.role == User.Role.ADMIN or instance.created_by_id == user.id
        ))
        if not allowed:
            data.pop("violator_phone", None)
        # Ticket photo and the attached report are private files: admins are told
        # they exist (and the report's name and size); nobody else is.
        if user and user.is_authenticated and user.role == User.Role.ADMIN:
            data["attachments"] = {
                "ticket_photo": bool(instance.ticket_photo),
                "report": ({"name": instance.report_name, "size": instance.report_size}
                           if instance.report_file else None),
            }
        return data

    def validate_violations(self, value):
        if not value:
            raise serializers.ValidationError("At least one violation must be selected.")
        return value

    # Fields that say WHICH citation this is, rather than what it records.
    # Writable on create, frozen afterwards — see validate().
    IDENTITY_FIELDS = ("alert", "officer", "violator")

    def validate(self, attrs):
        """A correction may change what the citation SAYS, never what it IS.

        `alert`, `officer` and `violator` are writable on create and must not
        be on update. CitationViewSet's permission authorises the edit against
        the citation as it currently stands — your own, on an open alert — so
        letting the same request move it onto a different alert, or credit it
        to a different officer, authorises one thing and performs another.

        `violator` is the sharpest of the three: it is resolved server-side
        FROM the entered names (see perform_create/perform_update), so an
        explicit id on update would pin the citation to a person record that
        does not match the name printed on it — which is precisely the
        mismatch perform_update re-resolves to prevent.

        Rejected rather than silently dropped: a client sending these is
        either a bug worth seeing or an attempt worth refusing, and neither
        should look like success. (resolve_alert and client_uuid ARE dropped
        quietly in perform_update — they are create-time instructions, not
        identity, and an older client may still send them.)
        """
        if self.instance is not None:
            frozen = [f for f in self.IDENTITY_FIELDS if f in attrs]
            if frozen:
                raise serializers.ValidationError({
                    f: "Cannot be changed after the citation is filed." for f in frozen
                })
        return attrs

    def get_violator_name(self, obj):
        return _format_full_name(obj.last_name_entered, obj.first_name_entered, obj.middle_name_entered, obj.suffix_entered)

    def get_violation_labels(self, obj):
        return [v.label for v in obj.violations.all()]


class AlertSerializer(serializers.ModelSerializer):
    type = serializers.SlugRelatedField(slug_field="code", queryset=ViolationType.objects.all())
    camera = serializers.SlugRelatedField(slug_field="code", queryset=Camera.objects.all(), required=False, allow_null=True)
    # Footage uploaded for testing is filed on a "<CODE>-TEST" camera; show it for what it is.
    camera_zone = serializers.SerializerMethodField()
    # True once a citation has been filed against this alert (closed banner: "Citation issued").
    citation_issued = serializers.SerializerMethodField()
    # "recorded" (uploaded clip with a Recorded-at time), "processed" (uploaded clip without one:
    # the time is when it was processed) or "live" (a real camera, real time).
    time_source = serializers.SerializerMethodField()
    # Where the camera is. The alert shows this as the location of the
    # violation -- the system knows which camera saw it, so the camera's own
    # address is the most precise honest answer it can give.
    camera_address = serializers.CharField(source="camera.address", read_only=True,
                                           default="")
    # Written/read by stable Officer id, not display name — Officer.name has
    # no uniqueness constraint, so matching by name risked merging two
    # different officers that happen to share a name (or silently failing
    # with MultipleObjectsReturned). officers_assigned_names is a read-only
    # convenience for clients that just want to display the names.
    officers_assigned = serializers.PrimaryKeyRelatedField(
        queryset=Officer.objects.all(), required=False, many=True
    )
    officers_assigned_names = serializers.SerializerMethodField()
    reviewed_by_name = serializers.SerializerMethodField()
    assigned_by_name = serializers.SerializerMethodField()
    # True when whoever reviewed (resolved/dismissed) this alert is also one
    # of the officers it was assigned to — i.e. the officer closed out their
    # own assignment, rather than a dispatcher acting on it. The Records page
    # uses this to show "Assigned by {dispatcher}" instead of a "Reviewed by
    # {officer}" that would just repeat the Officer column back.
    reviewed_by_is_assigned_officer = serializers.SerializerMethodField()
    # The watchers store a relative path (see core/media.py) — resolved to an
    # absolute URL here, against THIS request, so the host always matches
    # whatever the client actually connected through (localhost, a LAN IP, or
    # whichever ngrok forwarding host is live this session) instead of
    # whatever SITE_BASE_URL happened to be frozen as at write time. No
    # client writes these three fields via the API (only the watch_* commands
    # ever set them, directly through the ORM), so making them
    # SerializerMethodFields — always read-only — doesn't remove a write path.
    image_url = serializers.SerializerMethodField()
    video_url = serializers.SerializerMethodField()
    raw_video_url = serializers.SerializerMethodField()
    suspect_image_url = serializers.SerializerMethodField()
    flagged_vehicle_image_url = serializers.SerializerMethodField()
    object_crop_image_url = serializers.SerializerMethodField()

    # Spec 2: "watch/warning/violation" reads as three severities of the same
    # claim; Monitoring/Possible/Confirmed reads as three degrees of certainty,
    # which is what the score actually measures. Derived here rather than mapped
    # in the client so both dashboards and the officer app agree by default.
    level_label = serializers.SerializerMethodField()
    peak_level_label = serializers.SerializerMethodField()
    # AI checker cards (display only): badge, observations, checklist and the suggested
    # status, recomputed on every read from the stored reply and the CURRENT level.
    ai_context = serializers.SerializerMethodField()

    def get_camera_zone(self, obj):
        cam = obj.camera
        if cam is None:
            return ""
        # TEMPORARY (promo footage): uploaded-footage alerts are labelled as the
        # barangay's real camera. Restore: return "Uploaded footage" for -TEST codes.
        return "Hikvision DS-2CD1047G2" if cam.code.endswith("-TEST") else cam.name

    def get_citation_issued(self, obj):
        return obj.citations.exists()

    def get_time_source(self, obj):
        return (obj.cues or {}).get("time_source") or ("processed" if obj.camera and obj.camera.code.endswith("-TEST") else "live")

    def update(self, instance, validated_data):
        """Save only the fields the client sent. A full-row save would write back the whole row as
        it was loaded, and could undo an update the detector made to the same event in between
        (its status, evidence clip, last-seen time) while an officer is being assigned."""
        officers = validated_data.pop("officers_assigned", None)
        for name, value in validated_data.items():
            setattr(instance, name, value)
        if validated_data:
            instance.save(update_fields=list(validated_data))
        if officers is not None:
            instance.officers_assigned.set(officers)
        return instance

    def get_ai_context(self, obj):
        """The AI cards' data, or None when this kind has no checker at all.

        None is not the same as "unavailable". Unavailable means a check was
        expected and did not produce an answer — Ollama unreachable, the reply
        unparseable, still running — and the card should say so, because the
        reader is entitled to wonder where the AI's opinion went.

        Parking has no checker and never has: its question is a measurement
        ("how much of the vehicle is in the area, for how long"), already
        answered exactly by geometry, with nothing for a vision model to
        adjudicate. Rendering "AI context unavailable" on every one of its
        alerts advertises a missing feature that was never meant to be there.
        So the field is omitted entirely and the clients simply draw no card.
        """
        from core.vision import ai_checker, ai_status
        cues = obj.cues or {}
        kind = ai_checker.kind_for(cues.get("kind"))
        if kind is None:
            return None
        ctx = ai_status.ai_context(kind, obj.ai, obj.level, puff_only=bool(cues.get("puff_only")))
        request = self.context.get("request")
        if request is not None:
            ctx["frames"] = [request.build_absolute_uri(u) for u in ctx["frames"]]
        return ctx

    def get_level_label(self, obj):
        from core.vision.scoring import label_of
        return label_of(self._shown_level(obj)) if obj.level else ""

    @staticmethod
    def _shown_level(obj):
        """An event that ever reached Possible / Likely is never shown as Monitoring (rows written before the detector
        held the level at Possible still carry a faded 'monitoring' level)."""
        from core.vision.scoring import MONITORING, NOTIFY_LEVELS, WARNING
        return WARNING if obj.level == MONITORING and obj.peak_level in NOTIFY_LEVELS else obj.level

    def to_representation(self, obj):
        data = super().to_representation(obj)
        data["level"] = self._shown_level(obj)
        # The unblurred originals (core/vision/privacy.py): offered to admins
        # only, and only where the file exists. Everyone else gets no key at
        # all, so the blur cannot be switched off by a client that is not one.
        request = self.context.get("request")
        user = getattr(request, "user", None)
        from core.permissions import can_view_unblurred
        if user is not None and can_view_unblurred(user):
            from core.vision import privacy
            import os
            for field, url in (("original_video_url", obj.video_url),
                               ("original_raw_video_url", obj.raw_video_url)):
                if url and os.path.exists(privacy.original_path(url)):
                    kind = "annotated" if field == "original_video_url" else "raw"
                    data[field] = request.build_absolute_uri(
                        f"/api/alerts/{obj.code}/original/{kind}/")
        return data

    def get_peak_level_label(self, obj):
        """The highest status this event reached. The UI badges `level_label`
        (what it is NOW) and lists on this (what it earned)."""
        from core.vision.scoring import label_of
        return label_of(obj.peak_level) if obj.peak_level else ""

    class Meta:
        model = Alert
        fields = [
            "id", "code", "type", "status", "camera", "camera_zone",
            "camera_address", "timestamp",
            "confidence", "description", "image_url", "video_url", "raw_video_url",
            "officers_assigned", "officers_assigned_names", "needs_reassignment", "suspect", "notes",
            # Improper disposal only: the "likely dropped by" crop, why it
            # is (or is not) there, when the owner walked off, and where in
            # an uploaded clip this sits -- `timestamp` is wall clock.
            "suspect_image_url", "suspect_status", "owner_left_at", "footage_offset",
            "clip_offset", "annotated_offset",
            # Illegal parking only: a crop of the one vehicle this specific
            # alert fired for, so a busy frame with several vehicles the same
            # colour doesn't leave a reviewer guessing which box it was.
            "flagged_vehicle_image_url",
            # Improper disposal only: the exact crop handed to the zero-shot
            # bag check, beside its Object confidence.
            "object_crop_image_url",
            # Weighted-sum scoring (core/vision/scoring.py). `level` is what the
            # dashboard should badge on -- `confidence` is now a violation
            # likelihood, so a bare percentage badge reads differently than it
            # used to. `cues` is the audit trail: which indicators fired and
            # what each was worth.
            "level", "level_label", "peak_level", "peak_level_label", "last_seen_at",
            "object_confidence", "cues", "ai_context", "timeline", "citation_issued", "time_source",
            # `reviewed_valid` is the only one of these a client writes: it is
            # the human label calibrate_weights fits the final weights against.
            # The reviewer's identity is stamped server-side alongside it.
            "reviewed_valid", "reviewed_by", "reviewed_by_name", "reviewed_at",
            "assigned_by", "assigned_by_name", "assigned_at", "reviewed_by_is_assigned_officer",
        ]
        read_only_fields = [
            # Written by the detectors through the ORM only. A client that
            # could PATCH its own cue vector could rewrite the calibration
            # training data after the fact.
            "level", "level_label", "peak_level", "peak_level_label", "last_seen_at",
            "object_confidence", "cues", "ai_context", "timeline", "needs_reassignment",
            "suspect_status", "owner_left_at", "footage_offset", "clip_offset", "annotated_offset",
            "flagged_vehicle_image_url", "object_crop_image_url",
            # Who reviewed it is recorded FROM the authenticated request, so a
            # client cannot name somebody else as the reviewer.
            "reviewed_by", "reviewed_by_name", "reviewed_at",
            # Stamped server-side in perform_update/request_reassignment —
            # same reasoning as reviewed_by: a client naming its own assigner
            # would make the field meaningless as an audit trail.
            "assigned_by", "assigned_by_name", "assigned_at", "reviewed_by_is_assigned_officer",
        ]

    def get_officers_assigned_names(self, obj):
        return [o.name for o in obj.officers_assigned.all()]

    def get_reviewed_by_name(self, obj):
        """Display name of whoever reviewed this, or "" if nobody has.

        Survives the reviewer's account being deleted: reviewed_by is
        SET_NULL, so the alert keeps its label and simply loses the name
        rather than losing the review.
        """
        return str(obj.reviewed_by) if obj.reviewed_by else ""

    def get_assigned_by_name(self, obj):
        """Display name of the dispatcher/admin who assigned this alert's officers, or "" if
        nobody currently owns the assignment (never assigned, or cleared by a reassignment
        request). Survives the assigner's account being deleted, same as reviewed_by_name."""
        return str(obj.assigned_by) if obj.assigned_by else ""

    def get_reviewed_by_is_assigned_officer(self, obj):
        if obj.reviewed_by_id is None:
            return False
        return obj.officers_assigned.filter(user_id=obj.reviewed_by_id).exists()

    def _check_media_file(self, value):
        """Return None if value is a local media path whose file does not exist on disk."""
        if not value or value.startswith(("http://", "https://")):
            return value
        from django.conf import settings
        import os
        rel = value.lstrip("/")
        media_prefix = settings.MEDIA_URL.lstrip("/")
        if rel.startswith(media_prefix):
            rel = rel[len(media_prefix):]
        if not os.path.exists(os.path.join(settings.MEDIA_ROOT, rel)):
            return None
        return value

    def _resolve_media_url(self, value):
        if not value:
            return value
        # Already absolute — seed_demo.py's Unsplash CDN stills, or (pre-
        # migration-0027) an old row that was somehow missed — pass through
        # untouched rather than mangle a genuinely external URL.
        if value.startswith("http://") or value.startswith("https://"):
            return value
        request = self.context.get("request")
        if request is None:
            # No request in context (e.g. a serializer used outside a view) —
            # nothing to resolve against; return the bare path rather than
            # raise, so this never breaks a non-HTTP caller.
            return value
        return request.build_absolute_uri(value)

    def get_image_url(self, obj):
        return self._resolve_media_url(obj.image_url)

    def get_video_url(self, obj):
        return self._resolve_media_url(self._check_media_file(obj.video_url))

    def get_raw_video_url(self, obj):
        return self._resolve_media_url(self._check_media_file(obj.raw_video_url))

    def get_suspect_image_url(self, obj):
        return self._resolve_media_url(obj.suspect_image_url)

    def get_flagged_vehicle_image_url(self, obj):
        return self._resolve_media_url(obj.flagged_vehicle_image_url)

    def get_object_crop_image_url(self, obj):
        return self._resolve_media_url(obj.object_crop_image_url)


class SystemSettingsSerializer(serializers.ModelSerializer):
    # The spec value of every adjustable timing, so the UI can show 'default' and reset.
    spec_defaults = serializers.SerializerMethodField()

    def get_spec_defaults(self, obj):
        import datetime
        from core.vision.spec_settings import SPEC_DEFAULTS
        return {k: (v.strftime('%H:%M:%S') if isinstance(v, datetime.time) else v) for k, v in SPEC_DEFAULTS.items()}

    class Meta:
        model = SystemSettings
        fields = [
            "parking_enabled", "parking_confidence", "parking_dwell",
            "parking_move_tolerance", "parking_flagged_vehicle_enabled",
            "smoking_enabled", "smoking_confidence", "smoking_dwell",
            "thief_enabled", "thief_confidence", "thief_dwell",
            "drinking_enabled", "drinking_confidence", "drinking_dwell",
            "drinking_held_dwell", "drinking_evidence_max_age",
            "drinking_mouth_proximity", "drinking_cooldown_center_dist",
            "drinking_hours_enabled", "drinking_start", "drinking_end",
            "drinking_min_group", "drinking_group_duration", "drinking_passerby_filter",
            "disposal_enabled", "disposal_confidence",
            "disposal_static_seconds", "disposal_cooldown",
            "disposal_cooldown_dist", "disposal_min_area", "disposal_max_area",
            "disposal_ignore_movers",
            "disposal_warmup_seconds", "disposal_recheck_seconds",
            "disposal_recheck_enabled",
            "disposal_presence_recheck_seconds", "disposal_presence_recheck_enabled",
            "disposal_owner_radius", "disposal_owner_away_seconds",
            "disposal_owner_max_hold", "disposal_suspect_confidence",
            "disposal_object_crop_enabled",
            "disposal_collection_enabled", "disposal_collection_start",
            "disposal_collection_end", "disposal_collection_days",
            "vlm_enabled", "vlm_model", "vlm_model_holdup", "vlm_endpoint",
            "vlm_timeout", "far_mode",
            "object_confirm_seconds", "cue_hold_seconds", "monitoring_min_seconds", "smoking_puff_count", "smoking_puff_window_minutes",
            "holdup_loiter_seconds", "holdup_near_person_heights",
            "vlm_frames", "vlm_max_edge", "vlm_async",
            "alert_cooldown", "evidence_retention_days", "evidence_auto_purge", "show_testing_tools", "auto_start_detection",
            "recording_enabled", "recording_mode", "recording_segment_minutes",
            "recording_retention_days", "recording_max_gb", "recording_timestamp",
            "sms_alerts_enabled", "dispatcher_blur_toggle",
            "updated_at", "spec_defaults",
        ]
        read_only_fields = ["updated_at", "spec_defaults"]

    def validate(self, attrs):
        """Timings / conditions stay inside the ranges that still mean what the spec says."""
        from core.vision.spec_settings import LIMITS
        errors = {}
        for field, (low, high) in LIMITS.items():
            if field in attrs and not (low <= attrs[field] <= high):
                errors[field] = f"Must be between {low:g} and {high:g}."
        # The collection window: a PATCH may carry only one of the pair, so the other
        # half comes from the stored row.
        def current(name):
            return attrs.get(name, getattr(self.instance, name, None))
        if "disposal_collection_days" in attrs:
            from core.vision.disposal import parse_days
            try:
                attrs["disposal_collection_days"] = ",".join(
                    str(d) for d in parse_days(attrs["disposal_collection_days"]))
            except ValueError as exc:
                errors["disposal_collection_days"] = str(exc)
        if "disposal_collection_start" in attrs or "disposal_collection_end" in attrs:
            start, end = current("disposal_collection_start"), current("disposal_collection_end")
            if start is not None and end is not None and not start < end:
                errors["disposal_collection_end"] = "Must be later than the start time."
        if errors:
            raise serializers.ValidationError(errors)
        return attrs


class DetectionJobSerializer(serializers.ModelSerializer):
    created_by_name = serializers.CharField(source="created_by.display_name", read_only=True, default="")
    camera_code = serializers.CharField(source="camera.code", read_only=True, default="")
    # True for a job running against a live camera's stream_url — it has no
    # natural end (no EOF), so the dashboard should treat "Cancel" as "Stop"
    # rather than implying an in-progress run that will finish on its own.
    is_live = serializers.SerializerMethodField()

    class Meta:
        model = DetectionJob
        fields = [
            "id", "violation_type", "source_filename", "status", "started_at",
            "finished_at", "error", "created_by_name", "camera_code", "is_live", "recorded_at",
        ]
        # Every field here is set by the server (upload handling / the watcher
        # thread) — the client only ever POSTs the file + violation_type (or
        # camera_id for a live job), which the view's create() reads straight
        # off request.data/request.FILES, not through this serializer.
        read_only_fields = fields

    def get_is_live(self, obj):
        return obj.camera_id is not None


class UploadSessionSerializer(serializers.ModelSerializer):
    """Progress of one chunked upload — everything the client needs to resume.

    `received_indices` is read off the part directory on every call rather than
    stored, so it is always what the disk actually has (see the model). The
    client uploads whatever is missing from it, in any order.
    """

    received_indices = serializers.SerializerMethodField()
    received_bytes = serializers.SerializerMethodField()
    total_chunks = serializers.IntegerField(read_only=True)

    class Meta:
        model = UploadSession
        fields = [
            "id", "filename", "size", "chunk_size", "total_chunks",
            "received_indices", "received_bytes", "status", "staged_token",
            "created_at", "updated_at",
        ]
        # The whole row is server-controlled: create() builds it from the
        # declared filename/size/fingerprint, and chunks are plain binary
        # bodies that never pass through a serializer.
        read_only_fields = fields

    def get_received_indices(self, obj):
        return obj.received_indices()

    def get_received_bytes(self, obj):
        # A completed session has no parts left on disk (complete() consumes
        # them), so report the whole clip rather than 0 — a client that polls
        # right after completing must not see progress fall off a cliff.
        return obj.size if obj.status == UploadSession.Status.COMPLETE else obj.received_bytes()
