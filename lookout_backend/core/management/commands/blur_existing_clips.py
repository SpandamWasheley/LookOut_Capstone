"""Blur the heads in the evidence clips of alerts filed before blurring existed.

Resumable: a clip whose unblurred original is already in private_evidence is
skipped, so the command can be stopped and re-run at any time.
"""
import os
import time

from django.conf import settings
from django.core.management.base import BaseCommand

from django.db.models import Q

from core.models import Alert
from core.vision import privacy


class Command(BaseCommand):
    help = "Blur heads in the clips of existing alerts (newest first, resumable)."

    def add_arguments(self, parser):
        parser.add_argument("--limit", type=int, default=0, help="stop after N clips")
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, **opts):
        media = str(settings.MEDIA_ROOT)
        todo, seen = [], set()
        quiet = Q(peak_level="monitoring") | Q(peak_level="", level="monitoring")
        # Only the open Violations list: not Records (resolved/dismissed), not monitoring.
        qs = Alert.objects.filter(status__in=["active", "dispatched"]).exclude(quiet)
        for a in qs.order_by("-timestamp"):
            for url in (a.video_url, a.raw_video_url):
                if not url:
                    continue
                name = os.path.basename(str(url).split("?")[0])
                if not name or name in seen or name.startswith("DEMO_"):
                    continue
                seen.add(name)
                path = os.path.join(media, "violations", name)
                if not os.path.isfile(path) or os.path.exists(privacy.original_path(name)):
                    continue
                todo.append(path)
        if opts["limit"]:
            todo = todo[: opts["limit"]]
        self.stdout.write(f"{len(todo)} clips to blur")
        if opts["dry_run"]:
            return
        start = time.time()
        done = failed = 0
        for i, path in enumerate(todo, 1):
            n = privacy.blur_clip(path)
            if n < 0:
                failed += 1
            else:
                done += 1
            self.stdout.write(
                f"[{i}/{len(todo)}] {os.path.basename(path)} covered={n} "
                f"elapsed={int(time.time() - start)}s"
            )
            self.stdout.flush()
        self.stdout.write(f"finished: {done} blurred, {failed} failed/skipped")
