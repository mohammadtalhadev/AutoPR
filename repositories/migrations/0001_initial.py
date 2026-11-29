import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='Repository',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('github_id', models.BigIntegerField()),
                ('name', models.CharField(max_length=255)),
                ('full_name', models.CharField(max_length=255)),
                ('private', models.BooleanField(default=False)),
                ('language', models.CharField(blank=True, max_length=100)),
                ('html_url', models.URLField(blank=True)),
                ('default_branch', models.CharField(default='main', max_length=255)),
                ('enabled', models.BooleanField(default=False)),
                ('setup_command', models.CharField(blank=True, max_length=500)),
                ('test_command', models.CharField(blank=True, max_length=500)),
                ('docker_image', models.CharField(default='python:3.12-slim', max_length=255)),
                ('webhook_id', models.BigIntegerField(blank=True, null=True)),
                ('last_synced_at', models.DateTimeField(blank=True, null=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('owner', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='repositories', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'ordering': ['full_name'],
                'constraints': [models.UniqueConstraint(fields=('owner', 'github_id'), name='unique_repo_per_owner')],
            },
        ),
    ]
