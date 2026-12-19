from django.test import TestCase

from core.models import SystemSettings, User
from core.permissions import can_view_unblurred


class DispatcherBlurToggleTests(TestCase):
    def make(self, role):
        return User.objects.create_user(username=f"u_{role}", password="x", role=role)

    def set_switch(self, on):
        row = SystemSettings.load()
        row.dispatcher_blur_toggle = on
        row.save(update_fields=["dispatcher_blur_toggle"])

    def test_off_by_default_admin_only(self):
        self.assertFalse(SystemSettings.load().dispatcher_blur_toggle)
        self.assertTrue(can_view_unblurred(self.make("admin")))
        self.assertFalse(can_view_unblurred(self.make("dispatcher")))
        self.assertFalse(can_view_unblurred(self.make("both")))
        self.assertFalse(can_view_unblurred(self.make("officer")))

    def test_switch_on_lets_dispatchers_but_never_officers(self):
        self.set_switch(True)
        self.assertTrue(can_view_unblurred(self.make("dispatcher")))
        self.assertTrue(can_view_unblurred(self.make("both")))
        self.assertFalse(can_view_unblurred(self.make("officer")))

    def test_switch_off_again_takes_effect_immediately(self):
        user = self.make("dispatcher")
        self.set_switch(True)
        self.assertTrue(can_view_unblurred(user))
        self.set_switch(False)
        self.assertFalse(can_view_unblurred(user))
