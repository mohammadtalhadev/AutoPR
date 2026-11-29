import django.db.models.deletion
import uuid
from decimal import Decimal
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        ('repositories', '0001_initial'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='Job',
            fields=[
                ('id', models.UUIDField(default=uuid.uuid4, editable=False, primary_key=True, serialize=False)),
                ('kind', models.CharField(choices=[('NEW', 'New'), ('REVISION', 'Revision')], default='NEW', max_length=10)),
                ('source', models.CharField(choices=[('ISSUE', 'Issue'), ('PROMPT', 'Prompt'), ('PR_COMMENT', 'PR comment')], max_length=10)),
                ('issue_number', models.PositiveIntegerField(blank=True, null=True)),
                ('task_title', models.CharField(max_length=255)),
                ('task_body', models.TextField()),
                ('base_branch', models.CharField(max_length=255)),
                ('work_branch', models.CharField(blank=True, max_length=255)),
                ('status', models.CharField(choices=[('QUEUED', 'Queued'), ('RUNNING', 'Running'), ('SUCCEEDED', 'Succeeded'), ('FAILED', 'Failed'), ('CANCELLED', 'Cancelled')], db_index=True, default='QUEUED', max_length=10)),
                ('stage', models.CharField(blank=True, choices=[('CLONING', 'Cloning'), ('BASELINE_TESTS', 'Baseline tests'), ('CONTEXT', 'Context'), ('CODING', 'Coding'), ('TESTING', 'Testing'), ('COMMITTING', 'Committing'), ('PUBLISHING', 'Publishing')], max_length=15)),
                ('max_attempts', models.PositiveSmallIntegerField(default=3)),
                ('attempts_used', models.PositiveSmallIntegerField(default=0)),
                ('budget_usd', models.DecimalField(decimal_places=2, default=Decimal('0.50'), max_digits=6)),
                ('cancel_requested', models.BooleanField(default=False)),
                ('final_diff', models.TextField(blank=True)),
                ('commit_sha', models.CharField(blank=True, max_length=40)),
                ('error_message', models.TextField(blank=True)),
                ('input_tokens', models.PositiveIntegerField(default=0)),
                ('output_tokens', models.PositiveIntegerField(default=0)),
                ('total_cost_usd', models.DecimalField(decimal_places=6, default=Decimal('0'), max_digits=8)),
                ('celery_task_id', models.CharField(blank=True, max_length=255)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('started_at', models.DateTimeField(blank=True, null=True)),
                ('finished_at', models.DateTimeField(blank=True, null=True)),
                ('parent', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='revisions', to='jobs.job')),
                ('repository', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='jobs', to='repositories.repository')),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='jobs', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'ordering': ['-created_at'],
            },
        ),
        migrations.CreateModel(
            name='JobEvent',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('seq', models.PositiveIntegerField()),
                ('stage', models.CharField(blank=True, choices=[('CLONING', 'Cloning'), ('BASELINE_TESTS', 'Baseline tests'), ('CONTEXT', 'Context'), ('CODING', 'Coding'), ('TESTING', 'Testing'), ('COMMITTING', 'Committing'), ('PUBLISHING', 'Publishing')], max_length=15)),
                ('level', models.CharField(choices=[('INFO', 'Info'), ('WARNING', 'Warning'), ('ERROR', 'Error')], default='INFO', max_length=10)),
                ('message', models.TextField()),
                ('data', models.JSONField(default=dict)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('job', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='events', to='jobs.job')),
            ],
            options={
                'ordering': ['seq'],
                'constraints': [models.UniqueConstraint(fields=('job', 'seq'), name='unique_event_seq_per_job')],
            },
        ),
    ]
