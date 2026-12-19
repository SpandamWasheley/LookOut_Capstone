"""Evidence-clip privacy: blur the heads of everyone in a clip.

This is ANONYMISATION, the opposite of recognition. Nothing here finds out who
anybody is, matches a face to anything, stores an embedding or runs a face
detector (all of which are out of scope for LookOut -- see CLAUDE.md). It uses
what the pipeline already has: the YOLOv8-pose model that every detector loads
for the hand-to-mouth gesture. Its head keypoints (nose, eyes, ears) say where
a head is; when they are not visible (someone facing away, far away, or partly
hidden) the top of the person's box stands in for the head, so a person turned
the other way is still covered.

Design choices that matter:

* Applied to the FINISHED clip file, after every writer has done its work, so
  one function covers the annotated clip, the raw clip, and the stream-copied
  cut of an uploaded video. A blur wired into one writer would leave the other
  two clips of the same alert showing the face.
* Fails toward blurring. Low detection confidence is accepted (a stray blurred
  patch costs nothing; a missed face is the thing this exists to prevent), and
  each region is held for a few frames after its last sighting, so a frame the
  model missed does not flash a face for 1/12 of a second.
* Fails OPEN on error (the clip is kept, unblurred, and the failure is
  printed): an evidence clip that vanishes because the blur crashed would be a
  worse failure for the barangay than the clip as it was. The return value says
  which happened.

Turn it off with LOOKOUT_BLUR_FACES=0 (e.g. a test rig); it is on by default.
"""
import os
import shutil
import tempfile

import cv2
import numpy as np

ENABLED = os.environ.get("LOOKOUT_BLUR_FACES", "1").lower() not in ("0", "false", "no", "off")

# Where the UNBLURRED original of every clip is kept. Deliberately NOT under
# MEDIA_ROOT: everything there is served unauthenticated, and an unblurred
# copy there would make the blur decorative. Only an admin-only view reads it
# (views.alert_original), which is what lets an admin switch the blur off.
ORIGINALS_ROOT = os.environ.get("LOOKOUT_ORIGINALS_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "private_evidence")


def original_path(name_or_url):
    """Where the unblurred copy of the clip with this filename/URL lives."""
    return os.path.join(ORIGINALS_ROOT, os.path.basename(str(name_or_url).split("?")[0]))


# Low on purpose -- see "fails toward blurring" above.
POSE_CONF = 0.25
HEAD_KPT_CONF = 0.30
HEAD_KPTS = (0, 1, 2, 3, 4)          # nose, eyes, ears
HOLD_FRAMES = 4                      # keep a region this long after the last sighting
HEAD_FRACTION = 0.16                 # head height as a share of a person's box height
FALLBACK_TOP_FRACTION = 0.20         # no head keypoints: the top fifth of the box
PAD = 1.35                           # blur a bit more than the head itself


def _head_region(box, kpts):
    """(cx, cy, rx, ry) of an ellipse covering this person's head."""
    x1, y1, x2, y2 = box
    bh = max(1.0, float(y2 - y1))
    bw = max(1.0, float(x2 - x1))
    pts = [(float(kpts[i][0]), float(kpts[i][1])) for i in HEAD_KPTS if kpts[i][2] >= HEAD_KPT_CONF]
    if pts:
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        cx = (min(xs) + max(xs)) / 2.0
        cy = (min(ys) + max(ys)) / 2.0
        spread = max(max(xs) - min(xs), max(ys) - min(ys))
        size = max(bh * HEAD_FRACTION, spread * 1.9)
        return cx, cy, size * 0.5 * PAD, size * 0.62 * PAD
    # Facing away / too small for keypoints: the top of the person's box.
    size = min(bh * FALLBACK_TOP_FRACTION * 1.1, bw * 1.1)
    return (x1 + x2) / 2.0, y1 + size * 0.5, size * 0.5 * PAD, size * 0.62 * PAD


def _near(a, b):
    return abs(a[0] - b[0]) < max(a[2], b[2]) and abs(a[1] - b[1]) < max(a[3], b[3])


class HeadBlurrer:
    """Blurs heads frame by frame, carrying regions across missed detections."""

    def __init__(self, imgsz=960):
        self.imgsz = imgsz
        self._held = []          # [(region, age)]

    def regions_for(self, frame):
        from . import recognition
        people = recognition.detect_pose(frame, conf=POSE_CONF, imgsz=self.imgsz)
        fresh = [_head_region(box, kpts) for box, kpts in people]
        kept = [(r, 0) for r in fresh]
        for r, age in self._held:
            if age < HOLD_FRAMES and not any(_near(r, f) for f in fresh):
                kept.append((r, age + 1))
        self._held = kept
        return [r for r, _ in kept]

    def apply(self, frame):
        regions = self.regions_for(frame)
        if not regions:
            return frame, 0
        h, w = frame.shape[:2]
        mask = np.zeros((h, w), np.uint8)
        biggest = 0
        for cx, cy, rx, ry in regions:
            cv2.ellipse(mask, (int(cx), int(cy)), (max(2, int(rx)), max(2, int(ry))),
                        0, 0, 360, 255, -1)
            biggest = max(biggest, rx, ry)
        k = int(biggest * 1.2) | 1
        k = max(15, min(k, 151))
        blurred = cv2.GaussianBlur(frame, (k, k), 0)
        # Pixelate on top of the Gaussian: a blur alone can be partly undone on
        # a large, sharp head, a coarse mosaic cannot.
        small = cv2.resize(blurred, (max(1, w // 24), max(1, h // 24)), interpolation=cv2.INTER_AREA)
        mosaic = cv2.resize(small, (w, h), interpolation=cv2.INTER_NEAREST)
        mask3 = cv2.GaussianBlur(mask, (9, 9), 0)[:, :, None].astype(np.float32) / 255.0
        out = (mosaic.astype(np.float32) * mask3 + frame.astype(np.float32) * (1.0 - mask3))
        return out.astype(np.uint8), len(regions)


def blur_clip(path, scale=None):
    """Blur every head in the MP4 at `path`, in place. Returns the number of
    frames that had at least one head covered, or -1 when blurring is switched
    off or failed (the clip is left exactly as it was)."""
    if not ENABLED:
        return -1
    from .recognition import H264_ARGS, _run_ffmpeg
    path = str(path)
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        print(f"[privacy] cannot open {path} to blur it", flush=True)
        return -1
    fps = cap.get(cv2.CAP_PROP_FPS) or 12.0
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    with tempfile.NamedTemporaryFile(suffix=".mp4", delete=False) as tmp:
        raw_out = tmp.name
    final_tmp = path + ".blur.mp4"
    try:
        writer = cv2.VideoWriter(raw_out, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
        if not writer.isOpened():
            cap.release()
            return -1
        blurrer = HeadBlurrer()
        covered = 0
        while True:
            ok, frame = cap.read()
            if not ok:
                break
            frame, n = blurrer.apply(frame)
            covered += 1 if n else 0
            writer.write(frame)
        writer.release()
        cap.release()
        args = ["-i", raw_out]
        if scale:
            args += ["-vf", scale]
        args += [*H264_ARGS, "-movflags", "+faststart", final_tmp]
        if not _run_ffmpeg(args):
            return -1
        # Keep the original first: if this copy fails the clip is left exactly
        # as it was, rather than blurred with no way back.
        os.makedirs(ORIGINALS_ROOT, exist_ok=True)
        shutil.copy2(path, original_path(path))
        os.replace(final_tmp, path)
        return covered
    except Exception as exc:       # noqa: BLE001 -- see "fails OPEN" above
        print(f"[privacy] blur failed, clip kept as it was: {exc!r}", flush=True)
        return -1
    finally:
        cap.release()
        for p in (raw_out, final_tmp):
            try:
                os.unlink(p)
            except OSError:
                pass
