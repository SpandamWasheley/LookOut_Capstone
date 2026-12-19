"""Add AI context to alerts raised while Ollama was off.

    python manage.py ai_backfill              # one pass
    python manage.py ai_backfill --every 60   # keep going

The server also runs this by itself every minute while it is up (core/monitor.py
`ensure_ai_backfill`); this command is for doing it by hand, or on a machine
that is not running the server.
"""
import time

from django.core.management.base import BaseCommand

from core import ai_backfill


class Command(BaseCommand):
    help = "Run the AI checks that were deferred because Ollama was off."

    def add_arguments(self, parser):
        parser.add_argument("--every", type=int, default=0, help="repeat every N seconds")
        parser.add_argument("--limit", type=int, default=20, help="checks per pass")

    def handle(self, *args, **opts):
        while True:
            owed = ai_backfill.pending_count()
            done = ai_backfill.backfill_once(limit=opts["limit"], log_fn=self.stdout.write)
            self.stdout.write(f"{done} added, {owed - done} still waiting.")
            if not opts["every"]:
                return
            time.sleep(opts["every"])
