"""Give alerts their AI context after the fact.

When the checker is off, or Ollama is not running, a detector still cuts the
frames the checker would have been shown and writes them under
`media/violations/ai/alert<pk>/`, marking the alert `ai.state = "deferred"`
(core/vision/ai_checker.check_async with no client). This module is the other
half: once Ollama is reachable it reads those frames back, makes the call that
was owed, and stores the answer exactly where a live check would have.

Display-only, like the live check: nothing here touches an alert's score or
status. A failure leaves the frames in place and counts an attempt; after
MAX_ATTEMPTS the alert settles on "AI context unavailable".
"""
import logging
from pathlib import Path

from django.conf import settings
from django.utils import timezone

from core.models import Alert, SystemSettings
from core.vision import ai_checker

log = logging.getLogger(__name__)

MAX_ATTEMPTS = 3
# A live check that failed because the server went away mid-run is owed too.
RETRIABLE_ERRORS = ("URLError", "Connection", "timed out", "refused", "HTTP 5")


def _frames_dir(pk):
    return Path(settings.MEDIA_ROOT) / "violations" / "ai" / f"alert{pk}"


def _owed(ai):
    if not isinstance(ai, dict) or not ai.get("kind") or not ai.get("frame_files"):
        return False
    if int(ai.get("attempts") or 0) >= MAX_ATTEMPTS:
        return False
    state = ai.get("state")
    if state == "deferred":
        return True
    return state == "unavailable" and any(k in (ai.get("error") or "") for k in RETRIABLE_ERRORS)


def _client_for(cfg, kind):
    """The Ollama client for this kind of check, or None if it cannot be used."""
    model = cfg.vlm_model
    timeout = cfg.vlm_timeout
    if kind == "holdup" and getattr(cfg, "vlm_model_holdup", ""):
        model = cfg.vlm_model_holdup
        timeout = max(timeout, 180)
    client = ai_checker.OllamaClient(model=model, endpoint=cfg.resolved_vlm_endpoint, timeout=timeout)
    ok, why = client.available()
    if not ok:
        log.info("AI backfill: %s", why)
        return None
    return client


def pending_count():
    return sum(1 for a in Alert.objects.filter(ai__state__in=["deferred", "unavailable"])
               .values_list("ai", flat=True) if _owed(a))


def backfill_once(limit=5, log_fn=None):
    """Run up to `limit` owed checks, newest first. -> number completed.

    Stops at the first sign Ollama is unreachable rather than burning an
    attempt on every alert in the queue."""
    say = log_fn or (lambda m: None)
    cfg = SystemSettings.load()
    if not cfg.vlm_enabled:
        return 0
    done = 0
    clients = {}
    rows = Alert.objects.filter(ai__state__in=["deferred", "unavailable"]).order_by("-id")[:200]
    for alert in rows:
        if done >= limit:
            break
        ai = alert.ai
        if not _owed(ai):
            continue
        kind = ai["kind"]
        if kind not in clients:
            clients[kind] = _client_for(cfg, kind)
        client = clients[kind]
        if client is None:
            say("Ollama is not available; nothing to do yet.")
            return done
        files = sorted(_frames_dir(alert.pk).glob("ai_*.jpg"))
        images = [p.read_bytes() for p in files]
        if not images:
            Alert.objects.filter(pk=alert.pk).update(ai={**ai, "state": "unavailable",
                                                         "error": "the saved frames are gone"})
            continue
        result = ai_checker.check(client, kind, ai.get("system_note", ""), images,
                                  frame_files=ai.get("frame_files"))
        data = result.as_dict()
        attempts = int(ai.get("attempts") or 0) + 1
        data.update({
            # Whatever the call did, the frames and the note it was made from
            # stay on the row: a failed attempt must not make the next one
            # impossible by erasing them.
            "kind": kind,
            "system_note": ai.get("system_note", ""),
            "frame_files": ai.get("frame_files"),
            "trigger_level": ai.get("trigger_level"),
            "finished_at": timezone.now().isoformat(),
            "attempts": attempts,
            "backfilled": True,
            "state": ("done" if result.ok
                      else "deferred" if attempts < MAX_ATTEMPTS else "unavailable"),
        })
        # Only if nobody else answered it meanwhile.
        Alert.objects.filter(pk=alert.pk, ai__state=ai.get("state")).update(ai=data)
        say(f"{alert.code}: {'AI context added' if result.ok else 'failed: ' + result.error}")
        if result.ok:
            done += 1
    return done
