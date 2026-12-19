"""A flight recorder for one detector run over an uploaded clip.

WHY THIS EXISTS. The text log a run leaves (media/uploads/<clip>.log) says THAT
something happened ("this spot has already been reported — no alert") but not
to whom, where, or because of what: no candidate ids, no coordinates, no
distances, no record of which earlier alert was holding the spot. Working out
why one clip alerted a pile that a second run of the same clip did not took a
screen recording and guesswork. This keeps what the detector itself knows, in a
form that can be lined up against a screen recording by the ids and the footage
clock.

WHAT IT IS NOT. It is not evidence, it is not read by the application, and it
changes no decision: every call is wrapped so that a failure to write a trace
can never cost a run its alerts. Uploaded clips only -- a live camera would
write forever.

FORMAT. One JSON object per line: {"t": <footage seconds>, "k": <kind>, ...}.
While a run is going the file is plain `.jsonl` (readable even if the run is
killed); when it finishes it is gzipped to `.jsonl.gz` and the plain copy is
removed. Typical size: a few hundred KB plain, tens of KB gzipped, per clip.

STORAGE. Outside MEDIA_ROOT (media is served unauthenticated; a trace names
places and people-shaped boxes), and bounded on BOTH axes: at most `keep` runs
and at most `max_mb` in total, oldest deleted first. There is no setting that
turns the bound off, for the reason the CCTV tape has none: the failure it
prevents is a full disk, and a diagnostic aid that fills the disk the real
evidence needs is worse than none.

Pure stdlib -- no Django, no cv2 -- so it is testable on its own.
"""

from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import time
from pathlib import Path

DEFAULT_KEEP = 60            # runs
DEFAULT_MAX_MB = 150         # total, plain + gzipped
SNAPSHOT_EVERY = 5.0         # footage seconds between full state snapshots
FLUSH_EVERY = 2.0            # wall seconds between flushes to disk
STALE_PLAIN_SECONDS = 600    # a plain .jsonl this old belongs to a run that died

README = """\
Run traces -- one file per detector run over an uploaded clip.

Each line is a JSON object: {"t": footage seconds, "k": kind, ...}.
Open one with:  python manage.py trace_report <file or part of its name>

Kinds: run_start, frame, cand_new, cand_gone, snapshot, look, gate,
       created, restate, lost, gone, run_end.

Box coordinates are named: `box` is full-resolution pixels (x, y, w, h);
`center` is in the detector's own 960-wide working frame, which is the space
the "same spot" distance (disposal_cooldown_dist) is measured in.

Bounded automatically (newest 60 runs / 150 MB). Safe to delete any of it.
"""


def _safe_name(text: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(str(text)).name)[:80].strip("._")
    return stem or "run"


def _size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def prune(directory: Path, keep: int = DEFAULT_KEEP, max_mb: float = DEFAULT_MAX_MB,
          protect: Path | None = None) -> int:
    """Delete the oldest traces beyond `keep` files or `max_mb` megabytes.

    Never touches `protect` (the run that is writing right now). Returns how many
    files it removed. Never raises.
    """
    removed = 0
    try:
        files = [p for p in Path(directory).glob("*.jsonl*") if p != protect]
        files.sort(key=lambda p: p.stat().st_mtime)            # oldest first
        budget = int(max_mb * 1024 * 1024)
        total = sum(_size(p) for p in files) + (_size(protect) if protect else 0)
        count = len(files) + (1 if protect else 0)
        for path in files:
            if count <= keep and total <= budget:
                break
            total -= _size(path)
            count -= 1
            try:
                path.unlink()
                removed += 1
            except OSError:
                pass
    except OSError:
        pass
    return removed


def compact_stale(directory: Path, protect: Path | None = None) -> None:
    """Gzip any plain trace left behind by a run that was killed, so it too is small."""
    try:
        now = time.time()
        for path in Path(directory).glob("*.jsonl"):
            if path == protect:
                continue
            if now - path.stat().st_mtime < STALE_PLAIN_SECONDS:
                continue                     # may still be somebody's live run
            _gzip_in_place(path)
    except OSError:
        pass


def _gzip_in_place(path: Path) -> None:
    target = path.with_name(path.name + ".gz")
    try:
        with open(path, "rb") as src, gzip.open(target, "wb", compresslevel=6) as dst:
            shutil.copyfileobj(src, dst)
        path.unlink()
    except OSError:
        try:
            if target.exists():
                target.unlink()
        except OSError:
            pass


class RunTrace:
    """Append-only event log for one run. Every public method is exception-safe."""

    def __init__(self, directory, source, *, keep=DEFAULT_KEEP, max_mb=DEFAULT_MAX_MB,
                 snapshot_every=SNAPSHOT_EVERY):
        self.ok = False
        self.path = None
        self._fh = None
        self._last_flush = 0.0
        self._last_snapshot = None
        self.snapshot_every = float(snapshot_every)
        self._keep, self._max_mb = keep, max_mb
        try:
            self.dir = Path(directory)
            self.dir.mkdir(parents=True, exist_ok=True)
            readme = self.dir / "README.txt"
            if not readme.exists():
                readme.write_text(README, encoding="utf-8")
            stamp = time.strftime("%Y%m%d-%H%M%S")
            self.path = self.dir / f"{stamp}_{_safe_name(source)}.jsonl"
            self._fh = open(self.path, "w", encoding="utf-8")
            self.ok = True
            compact_stale(self.dir, protect=self.path)
            prune(self.dir, keep, max_mb, protect=self.path)
        except Exception:                                       # noqa: BLE001
            self.ok = False

    # ---- writing -----------------------------------------------------------

    def event(self, t, kind, **data):
        if not self.ok:
            return
        try:
            row = {"t": None if t is None else round(float(t), 2), "k": kind}
            row.update(data)
            self._fh.write(json.dumps(row, separators=(",", ":"), default=_jsonable) + "\n")
            now = time.monotonic()
            if now - self._last_flush >= FLUSH_EVERY:
                self._fh.flush()
                self._last_flush = now
        except Exception:                                       # noqa: BLE001
            self.ok = False                  # stop writing; never disturb the run

    def snapshot_due(self, t):
        """True once per `snapshot_every` footage seconds."""
        if not self.ok or t is None:
            return False
        if self._last_snapshot is None or t - self._last_snapshot >= self.snapshot_every \
                or t < self._last_snapshot:
            self._last_snapshot = t
            return True
        return False

    # ---- closing -----------------------------------------------------------

    def close(self, **summary):
        """Write the end marker, gzip the file, and apply the size bounds."""
        if self._fh is None:
            return
        try:
            if self.ok:
                self.event(None, "run_end", **summary)
            self._fh.flush()
            self._fh.close()
        except Exception:                                       # noqa: BLE001
            pass
        finally:
            self._fh = None
        try:
            _gzip_in_place(self.path)
            prune(self.dir, self._keep, self._max_mb)
        except Exception:                                       # noqa: BLE001
            pass


def _jsonable(value):
    """json.dumps fallback: numpy scalars, tuples of them, sets, anything odd."""
    try:
        if hasattr(value, "item"):
            return value.item()
        if isinstance(value, (set, frozenset)):
            return sorted(value)
        return str(value)
    except Exception:                                           # noqa: BLE001
        return None


def read(path):
    """Yield the events of a trace (plain or gzipped). A truncated file yields what it has."""
    path = Path(path)
    opener = gzip.open if path.suffix == ".gz" else open
    try:
        with opener(path, "rt", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    yield json.loads(line)
                except ValueError:
                    continue
    except (OSError, EOFError):
        return


def resolve(directory, name):
    """The newest trace whose filename contains `name` ('' -> newest overall), or None."""
    files = sorted(Path(directory).glob("*.jsonl*"), key=lambda p: p.stat().st_mtime,
                   reverse=True)
    for path in files:
        if not name or name.lower() in path.name.lower():
            return path
    return None
