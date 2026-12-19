from django.urls import include, path
from rest_framework.routers import DefaultRouter
from rest_framework_simplejwt.views import TokenRefreshView

from . import promo_fire, views

router = DefaultRouter()
router.register("zones", views.ZoneViewSet)
router.register("violation-types", views.ViolationTypeViewSet)
router.register("cameras", views.CameraViewSet)
router.register("officers", views.OfficerViewSet)
router.register("citations", views.CitationViewSet)
router.register("violators", views.ViolatorViewSet, basename="violator")
router.register("alerts", views.AlertViewSet)
router.register("dispatchers", views.DispatcherViewSet)
router.register("detection-jobs", views.DetectionJobViewSet)
# Resumable chunked upload of a detection source clip — a 200 MB POST that
# has to survive end to end is what this replaces. See UploadSessionViewSet.
router.register("uploads", views.UploadSessionViewSet, basename="upload")

urlpatterns = [
    # Kept FIRST and outside the router: the platform's health check must not
    # depend on any of the routing below resolving correctly.
    path("promo/fire/", promo_fire.promo_fire, name="promo_fire"),  # TEMPORARY (promo)
    path("health/", views.health, name="health"),
    path("auth/login/", views.LoginView.as_view(), name="login"),
    path("auth/refresh/", TokenRefreshView.as_view(), name="token_refresh"),
    # Blacklists the refresh token so signing out ends the session server-side,
    # not just in the one browser. See views.logout.
    path("auth/logout/", views.logout, name="logout"),
    path("auth/me/", views.me, name="me"),
    # Where to reach this account's phone. The officer app registers on
    # every launch and unregisters on sign-out.
    path("auth/push-token/", views.push_token, name="push_token"),
    path("auth/change-password/", views.change_password, name="change_password"),
    path("auth/change-email/send-code/", views.change_email_send_code, name="change_email_send_code"),
    path("auth/change-email/confirm/", views.change_email_confirm, name="change_email_confirm"),
    path("auth/forgot-password/send-code/", views.forgot_password_send_code, name="forgot_password_send_code"),
    path("auth/forgot-password/reset/", views.forgot_password_reset, name="forgot_password_reset"),
    path("dashboard/stats/", views.dashboard_stats, name="dashboard_stats"),
    path("barangays/", views.barangays, name="barangays"),
    path("settings/", views.SystemSettingsView.as_view(), name="system_settings"),
    path("settings/reset/", views.reset_spec_defaults, name="reset_spec_defaults"),
    path("monitor/", views.monitor_status, name="monitor_status"),
    path("monitor/start/", views.monitor_start, name="monitor_start"),
    path("monitor/stop/", views.monitor_stop, name="monitor_stop"),
    path("monitor/state/", views.monitor_state, name="monitor_state"),
    # The continuous tape (core/recording.py): what days have footage, what a
    # day holds, and the segments themselves. Outside the router because the
    # archive is files on disk, not a model.
    path("alerts/counts/", views.alert_counts, name="alert_counts"),
    path("alerts/<str:code>/original/<str:kind>/", views.alert_original, name="alert_original"),
    path("recordings/", views.recordings, name="recordings"),
    path("recordings/file/<str:name>/", views.recording_file, name="recording_file"),
    path("officers/send-code/", views.send_officer_code, name="send_officer_code"),
    path("officers/verify-code/", views.verify_officer_code, name="verify_officer_code"),
    path("personnel/register/", views.register_personnel, name="register_personnel"),
    path("", include(router.urls)),
]
