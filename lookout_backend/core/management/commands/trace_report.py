"""Read a run trace (core/vision/run_trace.py) without opening the raw JSON.

    python manage.py trace_report                      # list the saved runs, newest first
    python manage.py trace_report baasura              # summary of the newest run whose name contains "baasura"
    python manage.py trace_report baasura --from 5:30 --to 5:40
    python manage.py trace_report baasura --cand 41    # the whole life of one candidate id
    python manage.py trace_report baasura --refusals   # every "already reported" refusal, with the blocking place
    python manage.py trace_report baasura --kind created,restate

Times are FOOTAGE seconds, written m:ss or plain seconds. The footage clock
burned into the picture is a different number: it is the camera's own, which
runs from wherever the camera was when the clip began (see "clock_offset" in
the summary, worked out from the first alert).
"""

import json
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand

from core.vision import run_trace


def _seconds(text):
    if text in (None, ""):
        return None
    text = str(text)
    if ":" in text:
        minutes, seconds = text.split(":", 1)
        return int(minutes) * 60 + float(seconds)
    return float(text)


def _mmss(t):
    if t is None:
        return "   --  "
    return f"{int(t // 60):2d}:{t % 60:05.2f}"


class Command(BaseCommand):
    help = "List or read the run traces the disposal detector saves for uploaded clips."

    def add_arguments(self, parser):
        parser.add_argument("name", nargs="?", default=None,
                            help="Part of a trace's filename (newest match). Omit to list.")
        parser.add_argument("--dir", default=None)
        parser.add_argument("--from", dest="t_from", default=None)
        parser.add_argument("--to", dest="t_to", default=None)
        parser.add_argument("--cand", type=int, default=None, help="Only this candidate id.")
        parser.add_argument("--kind", default=None, help="Comma list: look,gate,created,...")
        parser.add_argument("--refusals", action="store_true",
                            help="Only refusals, with the place that blocked each.")
        parser.add_argument("--raw", action="store_true", help="Print events as JSON lines.")

    def handle(self, *args, **opts):
        directory = Path(opts["dir"] or Path(settings.BASE_DIR) / "run_traces")
        if opts["name"] is None:
            return self._list(directory)
        path = run_trace.resolve(directory, opts["name"])
        if path is None:
            self.stdout.write(f"No trace matching '{opts['name']}' in {directory}.")
            return
        events = list(run_trace.read(path))
        self.stdout.write(f"{path.name}  ({len(events)} events)")
        start = next((e for e in events if e.get("k") == "run_start"), {})
        self._summary(start, events)

        lo, hi = _seconds(opts["t_from"]), _seconds(opts["t_to"])
        kinds = set(opts["kind"].split(",")) if opts["kind"] else None
        selected = any([lo is not None, hi is not None, opts["cand"] is not None,
                        kinds, opts["refusals"]])
        if not selected:
            return
        self.stdout.write("")
        for event in events:
            t = event.get("t")
            if lo is not None and (t is None or t < lo):
                continue
            if hi is not None and (t is None or t > hi):
                continue
            if opts["cand"] is not None and event.get("cand", event.get("id")) != opts["cand"]:
                if not (event.get("k") == "snapshot"
                        and any(c.get("id") == opts["cand"] for c in event.get("cands", []))):
                    continue
            if opts["refusals"] and not (event.get("k") == "gate" and event.get("out") == "refused"):
                continue
            if kinds and event.get("k") not in kinds:
                continue
            self._print(event, opts)

    # ------------------------------------------------------------------

    def _list(self, directory):
        files = sorted(directory.glob("*.jsonl*"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not files:
            self.stdout.write(f"No traces yet in {directory}.")
            return
        total = sum(p.stat().st_size for p in files)
        self.stdout.write(f"{len(files)} trace(s), {total / 1024:.0f} KB in {directory}")
        for path in files:
            self.stdout.write(f"  {path.name}  {path.stat().st_size / 1024:.0f} KB")

    def _summary(self, start, events):
        zone = start.get("zone") or {}
        self.stdout.write(f"  job {start.get('job')}  camera {start.get('camera')}  "
                          f"dry_run {start.get('dry_run')}  zone from {zone.get('from')}")
        frame = next((e for e in events if e.get("k") == "frame"), {})
        if frame:
            self.stdout.write(f"  frame {frame.get('width')}x{frame.get('height')}  "
                              f"zone px {frame.get('zone_px')}  "
                              f"same-spot limit {frame.get('cooldown_limit_full_px')} px (full-res)")
        counts = {}
        for event in events:
            counts[event.get("k")] = counts.get(event.get("k"), 0) + 1
        self.stdout.write("  events: " + ", ".join(f"{k} {v}" for k, v in sorted(counts.items())))
        for event in events:
            if event.get("k") == "created":
                self.stdout.write(
                    f"  {_mmss(event['t'])}  CREATED {event.get('alert')}  cand {event.get('cand')}"
                    f"  {event.get('level')}  {event.get('garbage')}  box {event.get('box')}")
        end = next((e for e in events if e.get("k") == "run_end"), None)
        if end is None:
            self.stdout.write("  (no run_end: the run was stopped or is still going)")

    def _print(self, event, opts):
        if opts["raw"]:
            self.stdout.write(json.dumps(event))
            return
        kind, t = event.get("k"), event.get("t")
        body = {k: v for k, v in event.items() if k not in ("t", "k")}
        if kind == "gate" and event.get("out") == "refused":
            near = ", ".join(f"{p['alert']} {p['dist']}px{' BLOCKS' if p['blocks'] else ''}"
                             f" (idle {p['idle']}s)" for p in event.get("places", []))
            self.stdout.write(f"{_mmss(t)}  REFUSED cand {event.get('cand')} "
                              f"{event.get('level')} {event.get('garbage')} at {event.get('center')}"
                              f"  limit {event.get('limit')}  places: {near or 'none open'}")
        elif kind == "snapshot":
            self.stdout.write(f"{_mmss(t)}  snapshot  " + "  ".join(
                f"#{c['id']}:{c.get('status', '-')}{'/' + str(c['pct']) if 'pct' in c else ''}"
                f"{'@' + str(c['alert']) if c.get('alert') else ''}" for c in event.get("cands", [])))
            places = event.get("places") or []
            if places:
                self.stdout.write("          places  " + "  ".join(
                    f"{p['alert']}@{p['at']} idle {p['idle']}s" for p in places))
        else:
            self.stdout.write(f"{_mmss(t)}  {kind:9s} " + json.dumps(body, separators=(",", ":")))
