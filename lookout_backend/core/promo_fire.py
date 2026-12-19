"""TEMPORARY (promo filming): one keypress in the dashboard files a new alert.

POST /api/promo/fire/ (admin only) clones a real alert of a non-weapon type,
re-stamped as "now" and active/Possible, so it flows through the ordinary poll,
toast and chime. Reuses the source alert's evidence files; nothing is detected.
Remove with the route in urls.py and the key handler in admin_dashboard.jsx.
"""
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.response import Response

from .models import Alert
from .permissions import IsAdmin

SOURCE = "ALT-1258"  # the drinking alert whose footage is the clip on the CAM-TTN-01 tile


@api_view(["POST"])
@permission_classes([IsAdmin])
def promo_fire(request):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    manila = ZoneInfo("Asia/Manila")
    a = Alert.objects.get(code=SOURCE)
    # Same clock time as the original (6:31 PM Manila), but TODAY.
    orig = a.timestamp.astimezone(manila)
    ts = datetime.combine(timezone.now().astimezone(manila).date(), orig.timetz())
    ts = ts.replace(tzinfo=manila)
    seen_lag = (a.last_seen_at - a.timestamp) if a.last_seen_at else timedelta(0)
    a.pk = None; a.id = None; a.code = ""
    a.timestamp = ts; a.last_seen_at = ts + seen_lag; a.status = "active"
    a.level = a.level; a.needs_reassignment = False
    a.reviewed_valid = None; a.reviewed_by = None; a.reviewed_at = None
    a.assigned_by = None; a.assigned_at = None
    a.timeline = [{"t": ts.isoformat(), "type": "status", "label": "Possible", "by": "", "level": a.level}]
    a.save()
    return Response({"code": a.code, "type": a.type.code})
