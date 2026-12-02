import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('jobs', '0004_pullrequest_job_pull_request_and_more'),
    ]

    operations = [
        migrations.CreateModel(
            name='PRComment',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('github_comment_id', models.BigIntegerField(unique=True)),
                ('author_login', models.CharField(max_length=255)),
                ('body', models.TextField()),
                ('status', models.CharField(choices=[('QUEUED', 'Queued'), ('IGNORED', 'Ignored')], default='QUEUED', max_length=10)),
                ('ignore_reason', models.CharField(blank=True, max_length=255)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('job', models.OneToOneField(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='pr_comment', to='jobs.job')),
                ('pull_request', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='comments', to='jobs.pullrequest')),
            ],
        ),
    ]
