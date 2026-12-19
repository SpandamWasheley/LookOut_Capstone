import datetime
import json
import os
import time
from pathlib import Path

import cv2
from django.conf import settings
from django.core.management.base import BaseCommand
from django.utils import timezone

from core import descriptions, zones
from core.media import violation_media_path
from core.models import Alert, Camera, SystemSettings, ViolationType
from core.vision.progress import Spinner

# Importing recognition pulls in ultralytics and therefore torch — about four
# seconds of disk on this machine, and it happens before Django has even called
# handle(), so the command would otherwise sit silent from the moment it is
# typed. Spun here so the very first thing on screen is movement.
#
# tty_only: the test suite imports this module too, and the dashboard pipes a
# detector's stdout to a log file. Neither wants two extra lines about PyTorch.
with Spinner("Loading PyTorch", tty_only=True):
    from core.vision import preprocess as preproc           # noqa: E402
    from core.vision import trim as trimming                # noqa: E402
    from core.vision import debug_view                      # noqa: E402
    from core.vision import recognition                     # noqa: E402
    from core.vision import scoring                         # noqa: E402
    from core.vision import zone_autodetect as autodetect   # noqa: E402
    from core.vision.obstruction_zone import ObstructionZone  # noqa: E402

# Where draw_zone writes the polygon by default.
DEFAULT_ZONE_PATH = settings.BASE_DIR / "core" / "vision" / "zones" / "obstruction_zone.json"

PARKING_CAMERA_CODE = "CAM-SMOKE-01"
SETTINGS_REFRESH_SECONDS = 5  # re-poll SystemSettings this often, not every frame
# Live view only: a track with nothing banked is shown from its 3rd consecutive
# frame on. See _publish_subjects -- it touches no alert.
MIN_FRAMES_SHOWN = 3
# How often the per-vehicle ledger is checkpointed to disk. Short enough that a
# run stopped by hand still yields an evaluation, long enough to be invisible.
LEDGER_EVERY_SECONDS = 30


class Command(BaseCommand):
    # None means "save the annotated clip immediately" -- the old, synchronous
    # behaviour. Declared on the CLASS because watch_merged_all builds this
    # Command by hand and never runs handle(), so an instance attribute set
    # there would leave _schedule_clip reaching for a name that is not present.
    # _run_stream, which drains the queue, switches it on.
    pending = None

    help = (
        "Detects vehicles (car/motorcycle/bus/truck) for illegal-parking / "
        "obstruction monitoring. A vehicle is judged by how much of its ground "
        "footprint sits inside the drawn no-parking area, and for how long. Use "
        "--image PATH to check the area against a still, or run with no --image "
        "to watch --source."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--image",
            help="Path to a still image to run detection on once (test mode). "
                 "Without this, watches --source continuously.",
        )
        parser.add_argument(
            "--source",
            default="0",
            help="Live video source: a webcam index (default 0) or a stream URL "
                 "/ video file path. Use the RTSP URL for a real CCTV camera, "
                 "e.g. rtsp://user:pass@192.168.1.64:554/Streaming/Channels/102",
        )
        parser.add_argument(
            "--camera",
            default=PARKING_CAMERA_CODE,
            help=f"Camera code to attach alerts to (default {PARKING_CAMERA_CODE}). "
                 "Give each feed its own code when running one watcher per camera.",
        )
        parser.add_argument(
            "--confidence",
            type=float,
            default=None,
            help="Override the SystemSettings parking confidence (as 0-1). "
                 "Omit to use the dashboard 'Detection confidence' value.",
        )
        parser.add_argument(
            "--debug",
            action="store_true",
            help="Webcam mode: show a live preview window with boxes drawn on it.",
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Detect and save evidence images but write no Alert rows.",
        )
        parser.add_argument(
            "--timing",
            action="store_true",
            help="Measure per-stage inference time and GPU memory "
                 "(core/vision/timing.py) and write a JSON report when the run "
                 "ends. Detection and the zone rule are unchanged.",
        )
        parser.add_argument(
            "--timing-out",
            default="",
            help="Where --timing writes its JSON report "
                 "(default timing_watch_parking_<time>.json).",
        )
        parser.add_argument(
            "--far",
            action="store_true",
            help="Deprecated / no-op: long-range tiling is now ON by default "
                 "(whole-frame near pass AND tiling far pass every frame, merged). "
                 "Kept so existing commands don't break.",
        )
        parser.add_argument(
            "--fast",
            action="store_true",
            help="Near mode ONLY — the single whole-frame pass at imgsz 1280, no "
                 "tiling. Faster but weaker on distant vehicles.",
        )
        parser.add_argument(
            "--tiles",
            default="2x2",
            help="Far mode only: tiling grid as ROWSxCOLS (e.g. 2x2, 3x3). More "
                 "tiles reach further but cost more inference per frame.",
        )
        preproc.add_cli_flags(parser, ablatable=False)
        trimming.add_cli_flags(parser)
        # ---- single-polygon zone (core/vision/obstruction_zone.py) ---------
        parser.add_argument(
            "--zone", default=str(DEFAULT_ZONE_PATH),
            help="Path to the obstruction polygon JSON written by "
                 "`python manage.py draw_zone`. This is the rule this command "
                 "runs: a vehicle whose ground point sits inside the polygon "
                 "accrues seconds, and alerts once it reaches --alert-score.",
        )
        parser.add_argument(
            "--alert-score", type=float, default=None,
            help="Seconds inside the zone before a vehicle alerts. Omit to use "
                 "the camera's own value (the 'for N minutes' box in the zone "
                 "editor, x60; default 2 minutes). Time is counted in FOOTAGE "
                 "seconds for a file source, so a 30s clip can never reach a "
                 "300s score.",
        )
        parser.add_argument(
            "--no-auto-zone", action="store_true",
            help="Do not work the no-parking area out from the footage when "
                 "none is saved. Without this flag, a run with no area traces "
                 "one from where traffic drives (core/vision/zone_autodetect.py) "
                 "instead of refusing to start.",
        )
        parser.add_argument(
            "--inside-pct", type=int, default=None,
            help="Share of the vehicle's ground footprint that must be inside "
                 "the polygon for it to count as in the area, 5-100. Omit to "
                 "use the camera's own value (the 'Inside the road %%' box in "
                 "the zone editor; default 35). A share of the VEHICLE, so it "
                 "means the same thing on a motorcycle at the kerb and a truck "
                 "down the block.",
        )
        parser.add_argument(
            "--moving-weight", type=float, default=0.0,
            help="How fast the score grows while the vehicle is still MOVING, "
                 "as a fraction of the stopped rate. Default 0: only stopped "
                 "time counts, because a moving vehicle is not obstructing "
                 "anything. Raise it to give a crawling or stop-start vehicle "
                 "partial credit; 1.0 makes passing traffic accrue as fast as "
                 "a parked car, which on a busy road reaches any threshold "
                 "eventually.",
        )
        parser.add_argument(
            "--tracker", default="bytetrack", choices=["bytetrack", "botsort"],
            help="Vehicle association method (default bytetrack). The zone "
                 "rule is keyed on track id, so this is what decides whether a "
                 "parked car keeps one identity; ObstructionZone._absorb_lost "
                 "carries the banked seconds across when it does not.",
        )

    def handle(self, *args, **options):
        if options.get("timing"):
            return self._handle_timed(options)
        return self._handle(*args, **options)

    def _handle_timed(self, options):
        """--timing: install the stopwatches, run normally, write the report."""
        import time as _time
        from core.vision import timing
        timing.enable({"command": "watch_parking", "source": options["source"],
                       "camera": options["camera"], "tracker": options["tracker"],
                       "tiles": options["tiles"], "fast": options["fast"]})
        timing.install_frame_hook(type(self), "_run_zone", after=timing.zone_snapshot)
        timing.install_parking_alert_hook(type(self))
        timing.install_evidence_hook(type(self), "_create_alert")
        out = options.get("timing_out") or f"timing_watch_parking_{int(_time.time())}.json"
        try:
            return self._handle(**options)
        finally:
            path = timing.finalize(out)
            if path:
                self.stdout.write(self.style.SUCCESS(f"Timing report written: {path}"))

    def _handle(self, *args, **options):
        # ViolationType/Camera aren't created by any migration, so get_or_create
        # here self-heals a fresh DB the same way watch_curfew does.
        self.parking_type, _ = ViolationType.objects.get_or_create(
            code="parking",
            defaults={"label": "Parking Obstruction", "color": "#f97316", "icon": "car"},
        )
        self.camera, _ = Camera.objects.get_or_create(
            code=options["camera"],
            defaults={"name": "Hikvision DS-2CD1047G2", "status": Camera.Status.ONLINE},
        )
        self.violations_dir = settings.MEDIA_ROOT / "violations"
        os.makedirs(self.violations_dir, exist_ok=True)

        # Set here so _create_alert never AttributeErrors regardless of path —
        # --image test mode never runs _run_stream's setup below, which is the
        # only place these get their real values. Same pattern as
        # watch_drinking.py/watch_smoking.py.
        self.clip = None
        self._source_path = None
        self._video_pos_sec = None
        self._raw_buffer = None

        self.conf_override = options["confidence"]
        self.dry_run = options["dry_run"]
        self.trim = trimming.Trim(options["start"], options["end"])
        # Both modes by default (far already includes the near whole-frame pass);
        # --fast opts out to the single near pass.
        self.far = not options["fast"]
        self.preprocess = options["preprocess"]
        self.sharpen = options["sharpen"]
        # Our own config when one exists for the chosen tracker, else
        # ultralytics' stock file by bare name. Parking watches a fixed camera
        # for vehicles that are not moving, which wants a far longer lost-track
        # buffer than the general-purpose default — see the yaml.
        local_tracker = (settings.BASE_DIR / "core" / "vision" / "trackers"
                         / f"{options['tracker']}.yaml")
        self.tracker_name = (str(local_tracker) if local_tracker.is_file()
                             else f"{options['tracker']}.yaml")

        # The zone is the ONLY rule this command runs. There used to be two
        # others — a plain dwell timer ("parked in frame at all for 60s") and
        # the edge monitor now at detection_sandbox/obstruction.py — and which
        # got depended on how the command was started. Both are gone; having no
        # area is now a hard stop rather than a fallback, because falling back
        # to dwell would alert on every vehicle that merely stands still
        # anywhere in frame, which reads as a broken detector and not as a
        # missing polygon.
        #
        # The CAMERA RECORD comes first: that is what the dashboard's Edge
        # Zones editor writes, so an operator who traces the road in the
        # browser gets the detector they just configured. The JSON file is the
        # fallback for a terminal-only setup (draw_zone), and --zone forces it.
        # Opt IN to working the area out from the footage, explicitly and
        # here. _load_zone is also called by watch_merged_all, which is
        # documented to REFUSE without an area rather than fall back to
        # anything — so the default (see _auto_zone) is off, and inheriting
        # this method cannot quietly hand a caller a fallback it never asked
        # for. That is not hypothetical: it is what happened when the flag was
        # read from the options dict instead.
        self.auto_zone = not options.get("no_auto_zone")
        self.zone, where = self._load_zone(options)
        if self.zone is None:
            return
        self.stdout.write(self.style.SUCCESS(
            f"Obstruction zone from {where} "
            f"({self.zone.enter_fraction * 100:.0f}% of the vehicle inside, "
            f"{self.zone.alert_score:.0f}s to alert)."))

        # Reading yolov8n.pt off disk is the other four seconds, and it is
        # lazy — without this it would happen on the first frame instead, i.e.
        # silently, after the "Watching ..." line has already claimed the
        # detector is running. Pulled forward so the wait is where the user
        # expects it and has something moving on screen.
        with Spinner("Loading the vehicle model"):
            recognition.load_yolo()

        # The Run Detection page's live view. Every OTHER watcher gets this
        # from IncidentMixin._frame_start; this command is a plain BaseCommand
        # (it has no incidents — a vehicle either is in the zone or is not), so
        # it was the one detector that published nothing and left the page
        # saying "Waiting for the detector to start..." for the whole run.
        # None unless LOOKOUT_DEBUG_DIR is set, i.e. unless launched by the page.
        self.debug_pub = debug_view.DebugPublisher.from_env()
        self._area_sent = False     # the zone outline, published once
        try:
            rows, cols = (int(v) for v in options["tiles"].lower().split("x"))
            self.tiles = (rows, cols)
        except (ValueError, AttributeError):
            self.stdout.write(self.style.ERROR(
                f"Invalid --tiles {options['tiles']!r}; expected ROWSxCOLS like 2x2."
            ))
            return

        cfg = SystemSettings.load()
        if not cfg.parking_enabled:
            self.stdout.write(self.style.WARNING(
                "Parking detection is disabled in Settings (parking_enabled=False). "
                "Enable it in the dashboard, or it won't create alerts."
            ))
        if self.dry_run:
            self.stdout.write(self.style.WARNING(
                "DRY RUN: evidence images will be saved but no alerts created."))

        if options["image"]:
            conf = self.conf_override or (cfg.parking_confidence / 100)
            self._run_image(options["image"], conf)
        else:
            self._run_stream(options["source"], options["debug"])

    # ---- the single-polygon zone -------------------------------------------

    def _load_zone(self, options):
        """(ObstructionZone, where-it-came-from), or (None, "") after printing why.

        Two sources, camera record first:

          CAMERA  self.camera.edges, written by the dashboard's Edge Zones
                  editor (and staged onto the -TEST camera by an upload run).
                  Stored in the PIXELS of the frame it was drawn on, with that
                  frame's size alongside, so it is normalised here.
          FILE    the JSON draw_zone writes, already normalised 0-1. Used when
                  the camera has nothing, or whenever --zone is given
                  explicitly — a flag the operator typed outranks a stored
                  record.
        """
        # "Explicit" means the operator named a file. A caller that passes no
        # --zone at all (watch_merged_all defaults it to None) must fall to the
        # camera record, not be treated as having asked for a path of None.
        requested = options.get("zone") or ""
        explicit = bool(requested) and requested != str(DEFAULT_ZONE_PATH)
        # How much of the vehicle has to be in the area. --inside-pct wins;
        # otherwise the camera's own obstruction_pct, which IS the "Inside the
        # road %" box in the dashboard's zone editor — so that field drives the
        # rule again instead of being stored and ignored.
        pct = options["inside_pct"]
        if pct is None:
            pct = self.camera.obstruction_pct or 35
        # ...and how long it must hold it. The editor asks for MINUTES, the
        # zone counts SECONDS, so this is the one conversion between them.
        # Both boxes in that editor now drive the rule; before this the
        # minutes value was stored, staged onto the test camera by Run
        # Detection, and then read by nobody — every run used the CLI default
        # of 60s no matter what was typed.
        score = options["alert_score"]
        if score is None:
            score = (self.camera.obstruction_minutes or 2) * 60.0
        kwargs = {"alert_score": score,
                  "moving_weight": options["moving_weight"],
                  "enter_fraction": pct / 100.0}

        if not explicit:
            points = self._zone_points_from_camera()
            if points is not None:
                try:
                    return ObstructionZone(points, **kwargs), f"camera {self.camera.code}"
                except ValueError as exc:
                    self.stdout.write(self.style.ERROR(
                        f"The area saved on {self.camera.code} is unusable ({exc}). "
                        "Retrace it in Live Feeds -> Edge Zones."))
                    return None, ""

        zone_path = Path(requested or DEFAULT_ZONE_PATH)
        if not zone_path.is_file():
            # Nothing saved and nothing drawn — so work it out from the
            # footage rather than refusing. This is the ordinary path now, not
            # an emergency one: an operator who just wants parking watched
            # should not have to trace a polygon first, and the road is
            # something the footage can answer for itself.
            auto, note = self._auto_zone(options, kwargs)
            if auto is not None:
                return auto, note
            self.stdout.write(self.style.ERROR(
                f"No no-parking area for {self.camera.code}, none could be traced "
                f"from the footage, and no zone file at {zone_path}.\n"
                "Trace the road by hand either way:\n"
                "  * in the dashboard — Live Feeds -> Edge Zones (saved on the camera), or\n"
                f"  * on this machine — python manage.py draw_zone --source <rtsp-url-or-clip.mp4>\n"
                "(LEFT click adds a point, S saves, Q quits.) Then re-run this command."
            ))
            return None, ""
        try:
            return ObstructionZone.load(zone_path, **kwargs), str(zone_path)
        except (ValueError, KeyError, json.JSONDecodeError) as exc:
            self.stdout.write(self.style.ERROR(
                f"{zone_path} is not a usable zone ({exc}). Redraw it with "
                "`python manage.py draw_zone`."))
            return None, ""

    def _auto_zone(self, options, kwargs):
        """(ObstructionZone, description) traced from the source, or (None, "").

        Watches where traffic actually drives and hulls those ground contacts
        into the no-parking area — the same rule the dashboard and
        `manage.py trace_zone` use, so an auto-started run and a hand-checked
        one are judged by a polygon built the same way.

        Works on a clip and on a live camera alike: a clip is sampled by
        seeking, a stream by watching it for a while before enforcement begins.
        On a stream that costs real time up front, and the log says so, because
        a detector that appears to do nothing for half a minute is otherwise
        indistinguishable from one that has hung.

        Never fatal. Everything here degrades to "no zone traced" and lets the
        caller print the draw-it-by-hand instructions, because an unusable
        automatic answer must not take the manual route away with it.
        """
        # OFF unless the caller explicitly switched it on (watch_parking.handle).
        # watch_merged_all shares this method and must keep refusing without an
        # area, so the default cannot be "trace one".
        if not getattr(self, "auto_zone", False):
            return None, ""
        source = options.get("source")
        if not source:
            return None, ""
        self.stdout.write(
            f"No no-parking area saved for {self.camera.code} — working it out "
            f"from the footage (watching where traffic drives)...")

        try:
            points, report, frame = autodetect.trace_clip(
                source,
                # TRACE_IMGSZ, not the detection run's 1280: see its comment.
                lambda f: recognition.detect_vehicles(
                    f, imgsz=autodetect.TRACE_IMGSZ),
                max_samples=autodetect.MAX_SAMPLES,
            )
        except Exception as exc:                                # noqa: BLE001
            self.stdout.write(self.style.WARNING(
                f"Could not trace an area from the footage ({exc})."))
            return None, ""

        self.stdout.write(
            f"  {report['samples']} frame(s) sampled, "
            f"{report['detections']} vehicle detection(s), "
            f"{report['moving_tracks']} of {report['tracks']} track(s) moving.")

        if points is None:
            self.stdout.write(self.style.WARNING(f"  {report['reason']}"))
            return None, ""

        height, width = frame.shape[:2]
        norm = [[x / width, y / height] for x, y in points]
        try:
            zone = ObstructionZone(norm, **kwargs)
        except ValueError as exc:
            self.stdout.write(self.style.WARNING(
                f"  The traced area is unusable ({exc})."))
            return None, ""

        # Saved onto the camera so the NEXT run does not pay for this again,
        # and so the operator can see and adjust what the detector decided
        # rather than having to guess at it.
        #
        # Two conditions, and both matter. No ROAD stored: a traced area must
        # never overwrite one somebody drew on purpose -- or edited after an
        # earlier trace, which is the same thing. (A disposal area alone does
        # not count as a road: zones.has_road.) And not a "-TEST"
        # camera: those are per-RUN scratch for uploaded clips, so persisting
        # there would hand the next clip — a different street — this clip's
        # road, which is exactly the silent wrongness auto-tracing is supposed
        # to remove.
        #
        # The write replaces only the road side: the disposal area, if there
        # is one, is carried across (rescaled, since the two share one frame
        # size) rather than assigned over.
        saved = ""
        if not zones.has_road(self.camera.edges) and not self.camera.code.endswith("-TEST"):
            try:
                kept = zones.rescaled(
                    zones.disposal_entries(self.camera.edges),
                    (self.camera.edges_width, self.camera.edges_height), (width, height))
                self.camera.edges = zones.with_road(kept, autodetect.to_spec(points))
                self.camera.edges_width = width
                self.camera.edges_height = height
                self.camera.save(update_fields=["edges", "edges_width", "edges_height"])
                saved = f", saved onto {self.camera.code}"
            except Exception as exc:                            # noqa: BLE001
                # A zone that works for this run but could not be stored is
                # still a working run.
                self.stdout.write(self.style.WARNING(
                    f"  Traced the area but could not save it ({exc})."))

        self.stdout.write(self.style.SUCCESS(
            f"  Traced a {len(points)}-point area from "
            f"{report['ground_points']} sighting(s) of moving vehicles{saved}. "
            "Check it in Live Feeds -> Edge Zones."))
        return zone, "the footage (auto-traced)"

    def _zone_points_from_camera(self):
        """The camera's road polygon as normalised (0-1) points, or None.

        camera.edges may still hold the old kerb lines (open paths keyed
        left/right, no "type"). Those are not convertible — a half-plane
        running off to infinity is not a closed shape — so they read as "no
        zone" and the caller falls through to the file. The dashboard says the
        same thing to the operator when it opens such a camera.
        """
        stored = self.camera.edges or {}
        spec = next((s for s in stored.values()
                     if isinstance(s, dict) and s.get("type") == "zone"
                     and len(s.get("points") or []) >= 3), None)
        if spec is None:
            return None
        width = self.camera.edges_width
        height = self.camera.edges_height
        if not (width and height):
            # Without the frame it was drawn on, the pixels cannot be turned
            # into fractions and would be read as if the frame were 1x1.
            self.stdout.write(self.style.WARNING(
                f"{self.camera.code} has a saved area but no record of the frame size it "
                "was drawn at, so it cannot be scaled. Retrace it in Edge Zones."))
            return None
        return [[x / width, y / height] for x, y in spec["points"]]




    # ---- detection dispatch -----------------------------------------------

    def _preprocess(self, frame):
        """Enhance a dim/noisy frame before detection (no-op unless --preprocess,
        and daytime frames bypass inside preprocess() itself)."""
        if not self.preprocess:
            return frame
        return preproc.preprocess(frame, mode="near", sharpen=self.sharpen)

    def _detect(self, frame, conf):
        """Runs vehicle detection, using the long-range tiling cascade when
        --far is set, else the fast single (upsized) pass."""
        if self.far:
            return recognition.detect_vehicles_far(frame, conf=conf, tiles=self.tiles)
        return recognition.detect_vehicles(frame, conf=conf)

    # ---- single-image test mode -------------------------------------------

    def _run_image(self, path, conf):
        frame = recognition.load_image(path)
        if frame is None:
            self.stdout.write(self.style.ERROR(f"Could not read image: {path}"))
            return
        frame = self._preprocess(frame)

        vehicles = self._detect(frame, conf)
        if not vehicles:
            self.stdout.write(self.style.WARNING(
                f"No vehicles detected above confidence {conf}. "
                "Try lowering --confidence."
            ))
            return

        for (x1, y1, x2, y2, score, label) in vehicles:
            cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 0, 220), 2)
            recognition.draw_label(frame, f"{label} {score * 100:.0f}%",
                                   x1, max(y1 - 8, 0), (0, 0, 220))

        # No alert from a still. The rule is "inside the zone for N seconds",
        # and one frame carries no seconds — the old behaviour here alerted on
        # whichever vehicle scored highest, anywhere in frame, which is exactly
        # the trigger logic the zone replaced. Reported instead, so --image
        # stays useful for checking the polygon against a real frame.
        summary = ", ".join(sorted({v[5] for v in vehicles}))
        inside = [v for v in vehicles
                  if self.zone.fraction_inside(v[:4], frame.shape) >= self.zone.enter_fraction]
        self.zone.draw(frame)
        self.stdout.write(self.style.SUCCESS(
            f"Detected {len(vehicles)} vehicle(s): {summary}. "
            f"{len(inside)} inside the zone. No alert — the zone rule needs "
            f"{self.zone.alert_score:.0f}s and a still has none."
        ))

    # ---- live stream dwell mode -------------------------------------------

    def _open_capture(self, source):
        """Opens a webcam index or a stream URL / file path."""
        if source.isdigit():
            return cv2.VideoCapture(int(source))
        os.environ.setdefault("OPENCV_FFMPEG_CAPTURE_OPTIONS", "rtsp_transport;tcp|fflags;nobuffer|flags;low_delay|analyzeduration;500000|probesize;500000|stimeout;5000000")
        cap = cv2.VideoCapture(source, cv2.CAP_FFMPEG)
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        return cap


    def _run_stream(self, source, debug):
        cap = self._open_capture(source)
        if not cap.isOpened():
            self.stdout.write(self.style.ERROR(f"Could not open video source: {source}"))
            return

        # Live sources get the always-latest reader so slow far-mode processing
        # never falls behind the stream; a file is read directly.
        is_live = source.isdigit() or "://" in source
        reader = recognition.LatestFrameReader(
            cap, open_fn=lambda: self._open_capture(source),
            log=lambda m: self.stdout.write(self.style.WARNING(m)),
        ) if is_live else cap
        # A file source is seekable, so raw evidence clips can be cut straight
        # from it later (see _create_alert) instead of relying only on the
        # annotated buffer's sparser processed frames.
        self._source_path = None if is_live else source
        # Live sources can't be seeked backwards, so a live source gets its own
        # rolling buffer of RAW (unannotated) frames to cut a raw clip from
        # instead (see RawFrameRecorder's docstring).
        self._raw_buffer = recognition.RawFrameRecorder() if is_live else None
        # Jump straight to the chosen start rather than decoding and throwing
        # away everything before it — on CPU that discarded prefix costs the
        # same per frame as the part being tested.
        if self.trim.seek(cap, is_live):
            self.stdout.write(self.style.SUCCESS(
                f"Trimmed to {self.trim.describe()} of the clip."))

        # Settings are re-polled every few seconds (like watch_curfew) so edits
        # made in the dashboard's Parking config take effect live, without a
        # restart. CLI flags, if given, still win over the stored values.
        cfg = SystemSettings.load()
        self.cfg = cfg
        cfg_loaded_at = time.time()
        ledger_at = cfg_loaded_at
        # Rolling buffer of annotated frames — on an alert it's written out as
        # the evidence clip, so the card shows the vehicle's box (and, in
        # obstruction mode, the edge line) building up to the violation,
        # not just a single still. Same pattern as watch_drinking/watch_smoking.
        self.clip = recognition.ClipRecorder(seconds=recognition.CLIP_BUFFER_SECONDS, label=self.camera.code)
        # This loop drains, so it may defer: the clip is saved late and the
        # detection lands in the middle of it rather than on its last frame.
        self.pending = recognition.PendingClips()

        self.stdout.write(self.style.SUCCESS(
            f"Watching {source} [zone: {len(self.zone.points_norm)} points, "
            f"{self.zone.alert_score:.0f}s to alert, moving weight "
            f"{self.zone.moving_weight:g}, {self.tracker_name}]. "
            f"Time is {'wall clock' if is_live else 'footage position'}. "
            "Press Ctrl+C to stop."
        ))

        if debug:
            cv2.namedWindow("LookOut - watch_parking (debug)", cv2.WINDOW_NORMAL)

        try:
            while True:
                ok, frame = reader.read()
                if not ok:
                    if is_live:
                        time.sleep(0.02)
                        continue
                    # A file source that stops yielding frames has reached its
                    # end — finish rather than looping forever on a test video.
                    self.stdout.write(self.style.SUCCESS(
                        f"End of {source} — done."
                    ))
                    break

                # Buffer the frame RAW, before any drawing touches it — see
                # RawFrameRecorder.
                if self._raw_buffer is not None:
                    self._raw_buffer.add(frame, time.time())

                # Enhance dim/noisy frames before detection (daytime bypasses).
                frame = self._preprocess(frame)

                wall_now = time.time()
                if wall_now - cfg_loaded_at >= SETTINGS_REFRESH_SECONDS:
                    cfg = SystemSettings.load()
                    self.cfg = cfg
                    cfg_loaded_at = wall_now

                # Checkpoint the vehicle ledger while the run is alive.
                #
                # It used to be written only at the end, which meant a run that
                # was STOPPED left nothing at all -- and stopping a long run
                # early is the normal thing to do, not an edge case. The stop
                # is a kill (see DetectionJobViewSet.cancel), so there is no
                # shutdown hook to write it from: the only way to survive one
                # is to have written already. A few hundred lines of JSON every
                # half minute is nothing beside the frame loop.
                if wall_now - ledger_at >= LEDGER_EVERY_SECONDS:
                    ledger_at = wall_now
                    self._write_ledger()

                if not cfg.parking_enabled:
                    time.sleep(0.5)
                    continue

                # Content-time clock: video position for a file source (not
                # wall clock) so the parked-duration dwell measures the same
                # seconds a human watching the clip would see — even though
                # processing routinely runs far slower than real-time in
                # --far mode. Wall-clock for a live source, where video time
                # and wall-clock time are the same thing by definition.
                if self._source_path is not None:
                    self._video_pos_sec = reader.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
                    now_ts = self._video_pos_sec
                else:
                    now_ts = wall_now

                # Reported as an ordinary end-of-clip finish: a trimmed run and
                # a whole one must look identical to _watch_detection_job,
                # which only sees the exit code.
                if self.trim.past_end(now_ts, is_live):
                    self.stdout.write(self.style.SUCCESS(
                        f"End of {source} ({self.trim.describe()}) — done."))
                    break

                # Clean pixels for the live view, taken before _run_zone draws
                # the polygon and the boxes on this frame — the page draws its
                # own labels, and baked-in ones would double up.
                if self.debug_pub is not None:
                    self.debug_pub.stash(frame)
                    # Once, on the first real frame: the page cannot show which
                    # area a vehicle is being judged against unless it is told.
                    if not self._area_sent:
                        h, w = frame.shape[:2]
                        self.debug_pub.set_area(
                            [(x * w, y * h) for x, y in self.zone.points_norm])
                        self._area_sent = True

                conf = self.conf_override or (cfg.parking_confidence / 100)
                self._run_zone(frame, now_ts, conf)

                if self.debug_pub is not None:
                    self.debug_pub.commit(now_ts)

                # Buffer this annotated frame (the zone polygon and the vehicle
                # boxes are already drawn on it by _run_zone) for the evidence
                # clip.
                self.clip.add(frame, now_ts)
                # ...and write out any clip whose post-roll has now played.
                self._drain_pending(now_ts)

                if debug:
                    cv2.imshow("LookOut - watch_parking (debug)", frame)
                    if cv2.waitKey(1) & 0xFF == ord("q"):
                        break
        except KeyboardInterrupt:
            pass
        finally:
            if not self.dry_run:
                self._drain_pending(self._video_pos_sec or time.time(), final=True)
            reader.stop() if is_live else cap.release()
            if debug:
                cv2.destroyAllWindows()
            self._print_zone_table(is_live)
            self.stdout.write(self.style.SUCCESS("Stopped."))

    def _write_ledger(self):
        """The per-vehicle record as it stands. Safe to call at any moment."""
        zone = getattr(self, "zone", None)
        if zone is None or not getattr(zone, "seen", None) or not self._source_path:
            return None
        from core import evaluation
        return evaluation.write_ledger(
            self._source_path, threshold=zone.alert_score,
            enter_fraction=zone.enter_fraction,
            vehicles=sorted(zone.seen.values(), key=lambda r: r["first_seen"]),
            zone_points=[list(p) for p in zone.points_norm])

    @staticmethod
    def _clock(seconds):
        """m:ss, the way a clip's own scrub bar reads, because that is what an
        evaluation sheet is filled in from. None means it never happened."""
        if seconds is None:
            return "-"
        seconds = max(0.0, float(seconds))
        return f"{int(seconds) // 60}:{int(seconds) % 60:02d}"

    def _print_zone_table(self, is_live):
        """One row per vehicle the zone watched, printed when the run ends.

        For checking a run against ground truth: the SYSTEM's answer for when
        each vehicle entered the zone, when it was last inside, and when (or
        whether) it alerted. The columns a human has to fill in -- what the
        clip really shows -- are deliberately absent rather than guessed at.

        Only for a file run. A live camera has no end and no clip to hold a
        stopwatch against; its times are on the alert rows themselves.
        """
        # getattr throughout: this runs in a `finally`, which is reached by
        # paths that failed before a zone was ever built. A summary is not
        # worth masking the real error with an AttributeError.
        zone = getattr(self, "zone", None)
        if is_live or zone is None or not getattr(zone, "seen", None):
            return
        rows = sorted(zone.seen.values(), key=lambda r: r["first_seen"])
        # The same rows as a file, so the dashboard can show any one of them
        # with its own frame long after this process is gone. Printed table for
        # a person reading the log; ledger for anyone evaluating the run.
        from core import evaluation
        written = evaluation.write_ledger(
            self._source_path, threshold=zone.alert_score,
            enter_fraction=zone.enter_fraction, vehicles=rows,
            zone_points=[list(p) for p in zone.points_norm])
        self.stdout.write("")
        # The clip's own name, because that is the first column of the sheet
        # these rows get copied into and nobody should have to remember which
        # run produced which table.
        clip = Path(self._source_path).stem if self._source_path else "(live)"
        self.stdout.write(self.style.SUCCESS(
            # ASCII only: this table gets copied out of a console and a log
            # file, and an em-dash arrives as mojibake on a cp1252 terminal.
            f"Zone results for {clip} - threshold {zone.alert_score:.0f}s, "
            f"inside-the-zone rule {zone.enter_fraction * 100:.0f}% of the vehicle"))
        self.stdout.write(
            "  vehicle            | sys enter | sys leave | alert | dwell | note")
        for r in rows:
            note = ("alerted" if r["alerted_at"] is not None
                    else "never entered the zone" if not r["ever_inside"]
                    else f"in the zone, reached {r['max_score']:.0f}s of "
                         f"{zone.alert_score:.0f}s")
            name = f"{r['label'] or 'vehicle'} #{r['display_id']}"
            self.stdout.write(
                f"  {name:<18} | {self._clock(r['first_inside']):>9}"
                f" | {self._clock(r['last_inside']):>9}"
                f" | {self._clock(r['alerted_at']):>5}"
                f" | {r['max_score']:>4.0f}s | {note}")
        if written:
            self.stdout.write(f"  (vehicle ledger: {written.name})")

        # The evidence pack, written now rather than on request: a picture of
        # each vehicle at the three moments a reviewer has to put a time
        # against, and the table. Done here because this is the only point
        # where the clip, the area and the per-vehicle record are all to hand
        # -- afterwards the -TEST camera has been rewritten by the next run.
        #
        # Guarded by its own try inside build_pack: a run that has already
        # filed its alerts must not fail at the finish line over a still.
        from django.conf import settings as dj_settings
        pack_dir = (Path(dj_settings.MEDIA_ROOT) / "evaluation"
                    / Path(self._source_path).stem)
        self.stdout.write("  Writing the evidence pack (3 stills per vehicle)...")
        shots, table = evaluation.build_pack(
            self._source_path,
            {"vehicles": rows, "threshold_seconds": zone.alert_score,
             "enter_fraction": zone.enter_fraction,
             "zone_points": [list(p) for p in zone.points_norm]},
            pack_dir, log=lambda m: self.stdout.write(m))
        if table:
            self.stdout.write(self.style.SUCCESS(
                f"  {len(shots)} vehicle picture(s) and the table: {pack_dir}"))
        self.stdout.write("")

    def _schedule_clip(self, alert, video_name, now):
        """Queue a SECOND save of the annotated clip, once its post-roll plays.

        The first save already happened in _create_alert, before the row was
        written — that one is the guarantee: every alert has both an annotated
        and a raw clip from the instant it exists, so the player always offers
        the pair, and a run cancelled a second later still leaves usable
        evidence. Deferring the only save meant a window with no annotated
        clip at all, and a STOPPED run never wrote one, because SIGTERM ends
        the process before the flush in `finally` can run.

        This one is the improvement, not the evidence: by the time it fires
        the recorder holds the detection with `post_seconds` of footage after
        it, so the clip is centred on the violation instead of ending on it.
        _drain_pending overwrites video_url with that better copy. Losing it
        costs centring, never the clip.
        """
        if self.pending is None:
            return
        self.pending.schedule(
            alert.pk, self.clip, self.violations_dir / video_name,
            now if now is not None else time.time(),
            recognition.RAW_CLIP_POST_SECONDS)

    def _drain_pending(self, now, final=False):
        """Write any annotated clips whose post-roll has played, onto their rows.

        `final` empties the queue regardless: a run that reaches the end of its
        footage still owes every clip it scheduled, and an alert whose evidence
        was never written because the video ended two seconds later is a lost
        alert.
        """
        if self.pending is None:
            return
        for alert_pk, path, offset in (
                self.pending.flush(now) if final else self.pending.due(now)):
            fields = {"video_url": violation_media_path(path.name)}
            # The ANNOTATED clip's own offset. It has its own field because the
            # two clips are different lengths — writing this into clip_offset
            # would mark the raw clip at the wrong frame.
            if offset is not None:
                fields["annotated_offset"] = offset
            # clip_offset belongs to the raw clip, which on a FILE run is cut
            # from the source and already carries the truer number. Only a live
            # run, whose "raw" clip is this same rolling buffer, shares it.
            if offset is not None and self._source_path is None:
                fields["clip_offset"] = offset
            Alert.objects.filter(pk=alert_pk).update(**fields)

    # ---- the zone rule -----------------------------------------------------

    def _run_zone(self, frame, now_ts, conf):
        """One pass of the single-polygon rule: detect, score, draw, alert.

        Drawing is unconditional, not gated behind --debug: the annotated frame
        goes straight into the evidence clip, so the operator reviewing an alert
        sees the polygon the vehicle was judged against and the box colour that
        says why. A clip of an unmarked street is not evidence of an
        obstruction.
        """
        tracked = recognition.detect_vehicles_tracked(
            frame, conf=conf, tracker=self.tracker_name)
        # ObstructionZone wants (track_id, box, label, conf); labels are already
        # the lowercase COCO names (car/motorcycle/bus/truck) it filters on, so
        # no mapping is needed. Boxes with no id yet are passed through and
        # dropped inside update() — nothing can be scored without an identity.
        dets = [(tid, (x1, y1, x2, y2), label, score)
                for (x1, y1, x2, y2, score, label, tid) in tracked]

        hits = self.zone.update(dets, now_ts, frame.shape)
        self._publish_subjects(now_ts, dets, frame.shape)
        self.zone.draw(frame)

        for hit in hits:
            seconds = hit["score"]
            alert = self._create_alert(
                hit["conf"], hit["label"], frame,
                description=f"Obstruction: {hit['label']} stopped in zone {seconds:.0f}s",
                now=now_ts, hit=hit,
            )
            self.stdout.write(self.style.SUCCESS(
                (f"ALERT created: {alert.code}" if alert else "ALERT suppressed (dry run)")
                + f" [zone] #{hit['track_id']} {hit['label']} {seconds:.0f}s"
                  f" ({hit['conf'] * 100:.0f}%)"
            ))

    def _publish_subjects(self, now_ts, dets=(), frame_shape=None):
        """Tell the live view what each vehicle is doing this frame.

        Statuses are the DISPLAY names the other detectors publish via
        debug_view.status_for — "Likely" / "Possible" / "Monitoring" / "Below
        Monitoring", not the internal level codes. ProcessingView prints
        `status` verbatim and looks its colour up by that exact string, so
        publishing "warning" here showed the word "warning" on screen with no
        colour at all.

        The status waits for the dwell threshold itself:

            alerted ..... Possible    (the threshold was reached; "Likely" if enabled)
            anything else Monitoring  (seen; the timer shows how far along it is)

        Possible is NOT earned part-way, so a yellow box on screen always means
        an alert has been filed (or is being filed this frame). The seconds
        banked out of the threshold go out as the box's `detail`, so the Panel
        view shows "24/60s". `score` (the percentage) is the share of the way
        to the threshold, which is the thing an operator is waiting on.
        """
        if self.debug_pub is None:
            return
        # Display only: a track has to survive MIN_FRAMES_SHOWN consecutive
        # frames before the live view gets it. A fast motorcycle moves about
        # its own width between processed frames, so box-overlap tracking
        # gives it a new id nearly every frame -- half of all tracks on a busy
        # clip lived exactly one frame, and each left a box on screen, drawn
        # as a staircase behind the real vehicle. Those one-frame tracks can
        # never bank 60s, so hiding them changes no alert; anything with
        # seconds banked is always shown.
        prev = getattr(self, "_frames_seen", {})
        seen = {}
        for state in self.zone.states.values():
            if state.box is None or state.last_seen != now_ts:
                continue
            seen[("s", state.display_id)] = prev.get(("s", state.display_id), 0) + 1
            # Only what is actually being judged. `score > 0` keeps a vehicle
            # on screen through a frame where its box slips over the line, so
            # it does not flicker in and out of the list while its banked
            # seconds are still being held.
            if not state.inside and state.score <= 0:
                continue
            if (state.score <= 0 and not state.alerted
                    and seen[("s", state.display_id)] < MIN_FRAMES_SHOWN):
                continue
            # Possible (yellow) appears ONLY once the dwell threshold itself is
            # reached -- the moment the alert is filed. It used to turn yellow
            # at SCORE_WARNING (55%) of the way, which on a 60 s threshold put
            # "Possible" on a vehicle that had been there 33 s and showed a
            # warning the saved alert would never match. Before the threshold a
            # vehicle is Monitoring, and its timer (the `detail` below) says how
            # far along it is. Display only: it changes no score, timer or alert.
            if state.alerted:
                status = scoring.label_of(scoring.clamp_level(scoring.VIOLATION))      # "Likely", or "Possible" while LIKELY_ENABLED is off
            else:
                status = scoring.label_of(scoring.MONITORING)     # "Monitoring"
            # The seconds timer for the Panel view's box label: "24/60s".
            timer = f"{state.score:.0f}/{self.zone.alert_score:.0f}s"
            pct = min(100, round(state.score / max(self.zone.alert_score, 1e-6) * 100))
            # [{"name", "points"}], the shape debug_view.indicator_list produces
            # and ProcessingView's testing view reads as `${i.name} ${i.points}`.
            # Plain strings render as "undefined undefined".
            indicators = [
                {"name": "% of vehicle in zone",
                 "points": int(round(state.fraction * 100))},
                {"name": "seconds banked", "points": int(round(state.score))},
                {"name": "stopped" if state.stationary else "moving",
                 "points": int(round(state.score / max(self.zone.alert_score, 1e-6) * 100))},
            ]
            # Says out loud that a handover happened, so "the timer restarted"
            # and "the tracker renumbered it and the seconds carried over" stop
            # looking identical on screen.
            if state.inherited_from is not None:
                indicators.append({"name": f"inherited from #{state.inherited_from}",
                                   "points": int(round(state.inherited_seconds))})
            self.debug_pub.note(
                # display_id, not track_id: a vehicle that came back under a
                # new tracker id is the SAME subject and must not appear as a
                # second one starting from zero. Keyed on it too, or the view
                # would hold both the dead id and the live one.
                key=("parking", state.display_id), violation="parking",
                ident=state.display_id, box=state.box, status=status, score_pct=pct,
                indicators=indicators, multipliers={}, momentum=round(state.score, 1),
                kind="vehicle", detail=timer,
                # The short line for the box itself: what was detected, which
                # one it is, how much of it is in, and the timer. The same
                # phrase the evidence clip burns in, so the live view and the
                # saved clip read identically. Everything else -- the cue
                # list, momentum, the inheritance -- stays on the panel beside
                # the picture, which is where detail belongs: on a busy street
                # the assembled version was wider than the vehicles it
                # labelled and hid the footage underneath.
                tag=self._subject_tag(state, self.zone.alert_score),
            )

        # Vehicles the rule is NOT judging, published as "Below Monitoring".
        #
        # They have no zone state — a vehicle outside the polygon accrues
        # nothing and can never alert, which is the behaviour asked for. But
        # dropping them from the view entirely made a zone drawn over the wrong
        # strip of road look exactly like a detector that had gone blind: a
        # motorcycle parked a metre outside the area was found by YOLO at 0.6
        # confidence every single frame and simply never appeared on screen.
        #
        # ProcessingView already draws this status dashed and faded, and the
        # Panel view filters it out — so an operator still sees only what is
        # being judged, while the Testing view shows what was seen and passed
        # over. Which is the difference between "not watched" and "not found".
        watched = {st.display_id for st in self.zone.states.values()}
        for tid, box, label, conf in dets:
            if tid is None or tid in watched:
                continue
            seen[("d", tid)] = prev.get(("d", tid), 0) + 1
            if seen[("d", tid)] < MIN_FRAMES_SHOWN:
                continue
            # The actual share, not a flat zero. "outside the zone 0" answered
            # the question nobody was asking: what an operator needs to know is
            # HOW FAR outside — 48% reads as "nudge the polygon", 5% reads as
            # "that vehicle is nowhere near it". Cheap: one point-in-polygon
            # test per sample on a box we already have.
            share = (self.zone.fraction_inside(box, frame_shape) * 100
                     if frame_shape is not None else 0)
            self.debug_pub.note(
                key=("parking", tid), violation="parking", ident=tid, box=box,
                status=debug_view.BELOW, score_pct=0,
                indicators=[
                    {"name": "% of vehicle in zone", "points": int(round(share))},
                    # The label renders as "<name> <points>", so the bar has to
                    # be the NUMBER to read as "needs 50" rather than "needs 50% 0".
                    {"name": "needs", "points": int(round(self.zone.enter_fraction * 100))},
                ],
                multipliers={}, momentum=0.0, kind="vehicle",
                # Named too, so a vehicle the rule declined to judge is
                # visibly a judged-and-rejected one rather than something the
                # detector never saw.
                tag=f"{label or 'vehicle'} #{tid} · {share:.0f}% in · needs "
                    f"{self.zone.enter_fraction * 100:.0f}%",
            )
        # Only ids present this frame are kept, so the map stays the size of
        # one frame's detections however long the run is.
        self._frames_seen = seen

    @staticmethod
    def _subject_tag(state, threshold=None):
        """`car #9 · 100% in · 24/60s · STOP` — the whole verdict in one line."""
        parts = [f"{state.label or 'vehicle'} #{state.display_id}",
                 f"{state.fraction * 100:.0f}% in"]
        if threshold:
            parts.append(f"{state.score:.0f}/{threshold:.0f}s")
        if state.stationary:
            parts.append("STOP")
        return " · ".join(parts)

    # ---- shared alert creation --------------------------------------------

    def _zone_cues(self, hit):
        """What the zone rule measured, for the alert row. Empty for a path
        that has no hit (the --image test mode), never a half-filled one."""
        if not hit:
            return {}
        return {"zone": {
            "vehicle": hit.get("display_id", hit.get("track_id")),
            "label": hit.get("label", ""),
            "dwell_seconds": hit.get("score"),
            "entered_at": hit.get("first_inside"),
            "alerted_at": hit.get("t"),
            "fraction_inside": hit.get("fraction"),
            "threshold_seconds": self.zone.alert_score if self.zone else None,
            "enter_fraction": self.zone.enter_fraction if self.zone else None,
        }}

    def _create_alert(self, score, label, frame, description, now=None, hit=None):
        ts_label = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
        tag = label.replace(" ", "_")
        filename = f"{ts_label}_parking_{tag}.jpg"
        cv2.imwrite(str(self.violations_dir / filename), frame)
        image_url = violation_media_path(filename)

        # The ONE vehicle this alert is about, cropped out of the same frame.
        # The full image above shows every vehicle the zone is watching, which
        # on a busy street is routinely two or three boxes the same "accruing"
        # colour at once — this is the disambiguator, a picture of just the
        # box that actually reached the threshold. Cropped from `frame` AFTER
        # self.zone.draw() has already burned in that box's own label, so the
        # crop carries its "N% in, M/60s" tag with it rather than a bare
        # vehicle nobody can check against the table. Padded generously on top
        # for that label, which is drawn above the box.
        flagged_vehicle_image_url = ""
        cfg = getattr(self, "cfg", None)
        box = hit.get("box") if hit else None
        if box is not None and frame is not None and (
                cfg is None or cfg.parking_flagged_vehicle_enabled):
            fh, fw = frame.shape[:2]
            x1, y1, x2, y2 = box
            pad_x = max(15, int(0.15 * (x2 - x1)))
            pad_top = max(45, int(0.4 * (y2 - y1)))
            pad_bottom = max(15, int(0.1 * (y2 - y1)))
            cx1 = max(0, int(x1) - pad_x)
            cy1 = max(0, int(y1) - pad_top)
            cx2 = min(fw, int(x2) + pad_x)
            cy2 = min(fh, int(y2) + pad_bottom)
            crop = frame[cy1:cy2, cx1:cx2]
            if crop.size:
                flagged_name = f"{ts_label}_parking_{tag}_vehicle.jpg"
                cv2.imwrite(str(self.violations_dir / flagged_name), crop)
                flagged_vehicle_image_url = violation_media_path(flagged_name)

        # Write the ~30s evidence clip (annotated frames leading up to the
        # alert) — same pattern as watch_drinking/watch_smoking/watch_thief.
        # self.clip stays None for --image test mode, which never runs
        # _run_stream's setup and has no timeline of frames to buffer anyway.
        # NOT saved here: ClipRecorder holds the frames BEFORE now, so saving
        # at this moment yields a clip that ends on the detection -- the
        # approach, then nothing. Scheduled below once the row exists.
        video_name = f"{ts_label}_parking_{tag}.mp4"
        # Empty on the row at first: _drain_pending fills it in once the
        # post-roll has played and the clip actually exists.
        # Saved BEFORE the row is written, so the row never exists without
        # its annotated clip even for an instant. It is saved again later,
        # centred on the detection — see _schedule_clip.
        video_url = ""
        annotated_offset = None
        clip_path = self.violations_dir / video_name
        if self.clip is not None:
            fired_at = now if now is not None else time.time()
            self.clip.add(frame, fired_at)
            if self.clip.save(clip_path, mark_at=fired_at):
                video_url = violation_media_path(video_name)
                # This first copy is pre-roll only, so the detection is its
                # LAST frame. Recorded rather than left null: the marker then
                # sits at the end, which is the truth and explains why there
                # is no aftermath to watch. _drain_pending moves it once the
                # centred copy replaces this one.
                # In PLAYBACK seconds, which is what the player seeks in --
                # and this first copy is pre-roll only, so it is the end of
                # the clip. span() is the capture clock and is a different
                # number whenever frames did not arrive evenly.
                annotated_offset = self.clip.mark_offset

        # RAW (unannotated, full source frame rate/resolution) clip. File
        # sources cut straight from the source file (best quality, real fps);
        # live sources fall back to the rolling RawFrameRecorder buffer.
        raw_video_url = ""
        raw_name = f"{ts_label}_parking_{tag}_raw.mp4"
        raw_path = self.violations_dir / raw_name
        # Where the detection sits INSIDE the clip about to be cut, for the
        # player's marker. Only the file path can answer: a live source's raw
        # clip is a rolling pre-roll buffer whose last frame is the detection,
        # which needs no marker.
        clip_offset = None
        if self._source_path is not None and self._video_pos_sec is not None:
            start = max(0.0, self._video_pos_sec - recognition.RAW_CLIP_PRE_SECONDS)
            duration = recognition.RAW_CLIP_PRE_SECONDS + recognition.RAW_CLIP_POST_SECONDS
            cut_ok = recognition.cut_raw_clip(self._source_path, start, duration, raw_path)
            if cut_ok:
                clip_offset = self._video_pos_sec - start
        elif self._raw_buffer is not None:
            cut_ok = self._raw_buffer.save(raw_path)
        else:
            cut_ok = False
        if cut_ok:
            raw_video_url = violation_media_path(raw_name)
            self.stdout.write(self.style.SUCCESS(f"  raw clip: {raw_name}"))
        else:
            self.stdout.write(self.style.WARNING(
                "  raw clip not produced (see ffmpeg log above if one was attempted)"
            ))

        if self.dry_run:
            return None

        alert = Alert.objects.create(
            type=self.parking_type,
            status=Alert.Status.ACTIVE,
            camera=self.camera,
            timestamp=timezone.now(),
            confidence=score,
            # `score` here is the YOLO detection confidence of the vehicle, which
            # is exactly what the alert card's "Object confidence" box shows.
            object_confidence=score,
            description=description,
            # WHERE IN THE SOURCE this happened, for a run against an uploaded
            # clip -- the number an accuracy table compares with the time a
            # human noted while watching the same clip. Only a file has such a
            # position; on a live camera the timestamp above is the answer.
            # (watch_disposal has recorded this for a while; parking alerts
            # carried no source position at all, so an evaluation had to be
            # done by eye against the video.)
            footage_offset=(self._video_pos_sec
                            if self._source_path is not None else None),
            # What the zone rule actually measured, kept with the alert rather
            # than only printed: the dwell it fired on, when it first put this
            # vehicle inside, how much of the vehicle was in, and the two
            # settings in force. An alert that cannot say which threshold it
            # was judged against cannot be checked afterwards.
            cues=self._zone_cues(hit),
            # The zone rule only ever files a row once a vehicle REACHES the
            # dwell threshold -- there is no separate "still counting" row the
            # way the other four detectors' Monitoring watchlist entries are.
            # So every row this command writes is already past that point, the
            # same moment _publish_subjects calls "alerted" on the live view,
            # and gets the same status: Likely, clamped to Possible while
            # LIKELY_ENABLED is off. Without this, `level` stayed blank (its
            # field default) and the Status card showed "-" for every parking
            # alert instead of the Possible/Likely badge every other violation
            # card carries.
            level=scoring.clamp_level(scoring.VIOLATION),
            peak_level=scoring.clamp_level(scoring.VIOLATION),
            image_url=image_url,
            flagged_vehicle_image_url=flagged_vehicle_image_url,
            video_url=video_url,
            raw_video_url=raw_video_url,
            clip_offset=clip_offset,
            annotated_offset=annotated_offset,
            suspect=label,
        )
        # Filled in by _drain_pending once the post-roll has played. A raw clip
        # cut from a FILE already spans both sides of the detection, so only the
        # annotated one waits.
        if self.clip is not None:
            self._schedule_clip(alert, video_name, now)
        return alert
