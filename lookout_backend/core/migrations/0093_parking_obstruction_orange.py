"""Show parking as "Parking Obstruction", orange, with a car icon.

Display-only, like 0024/0079: the code stays "parking". Only a row still
carrying the old name/colour is touched, so an operator's own edit survives.
"""
from django.db import migrations


def forward(apps, schema_editor):
    VT = apps.get_model("core", "ViolationType")
    VT.objects.filter(code="parking", label="Illegal Parking").update(label="Parking Obstruction")
    VT.objects.filter(code="parking", color="#ef4444").update(color="#f97316")
    VT.objects.filter(code="parking").update(icon="car")


def back(apps, schema_editor):
    VT = apps.get_model("core", "ViolationType")
    VT.objects.filter(code="parking", label="Parking Obstruction").update(label="Illegal Parking")
    VT.objects.filter(code="parking", color="#f97316").update(color="#ef4444")


class Migration(migrations.Migration):
    dependencies = [("core", "0092_zonepreset")]
    operations = [migrations.RunPython(forward, back)]
