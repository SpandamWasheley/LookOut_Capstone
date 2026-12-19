from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0086_systemsettings_parking_flagged_vehicle_enabled"),
    ]

    operations = [
        migrations.AddField(
            model_name="systemsettings",
            name="disposal_recheck_enabled",
            field=models.BooleanField(default=True),
        ),
        migrations.AddField(
            model_name="systemsettings",
            name="disposal_presence_recheck_seconds",
            field=models.PositiveSmallIntegerField(default=15),
        ),
        migrations.AddField(
            model_name="systemsettings",
            name="disposal_presence_recheck_enabled",
            field=models.BooleanField(default=True),
        ),
    ]
