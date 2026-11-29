from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("core", "0088_recording_retention_30_days"),
    ]

    operations = [
        migrations.AddField(
            model_name="alert",
            name="needs_reassignment",
            field=models.BooleanField(default=False),
        ),
    ]
