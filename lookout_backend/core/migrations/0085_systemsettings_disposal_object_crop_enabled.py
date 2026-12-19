from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0084_alert_object_crop_image_url"),
    ]

    operations = [
        migrations.AddField(
            model_name="systemsettings",
            name="disposal_object_crop_enabled",
            field=models.BooleanField(default=True),
        ),
    ]
