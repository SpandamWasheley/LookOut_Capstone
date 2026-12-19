from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0082_recording_mode_both"),
    ]

    operations = [
        migrations.AddField(
            model_name="alert",
            name="flagged_vehicle_image_url",
            field=models.URLField(blank=True),
        ),
    ]
