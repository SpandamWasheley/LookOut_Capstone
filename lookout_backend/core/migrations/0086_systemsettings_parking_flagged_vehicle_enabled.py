from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0085_systemsettings_disposal_object_crop_enabled"),
    ]

    operations = [
        migrations.AddField(
            model_name="systemsettings",
            name="parking_flagged_vehicle_enabled",
            field=models.BooleanField(default=True),
        ),
    ]
