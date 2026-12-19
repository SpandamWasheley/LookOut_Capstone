from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0083_alert_flagged_vehicle_image_url"),
    ]

    operations = [
        migrations.AddField(
            model_name="alert",
            name="object_crop_image_url",
            field=models.URLField(blank=True),
        ),
    ]
