from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('jobs', '0006_workspacesettings'),
    ]

    operations = [
        migrations.AddField(
            model_name='workspacesettings',
            name='max_jobs_per_day',
            field=models.PositiveSmallIntegerField(blank=True, null=True),
        ),
    ]
