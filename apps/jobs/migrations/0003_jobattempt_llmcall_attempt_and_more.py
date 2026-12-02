import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('jobs', '0002_job_llm_provider_llmcall'),
    ]

    operations = [
        migrations.CreateModel(
            name='JobAttempt',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('number', models.PositiveSmallIntegerField()),
                ('status', models.CharField(choices=[('RUNNING', 'Running'), ('PASSED', 'Passed'), ('FAILED', 'Failed'), ('ERROR', 'Error')], default='RUNNING', max_length=10)),
                ('stage', models.CharField(blank=True, choices=[('CLONING', 'Cloning'), ('BASELINE_TESTS', 'Baseline tests'), ('CONTEXT', 'Context'), ('CODING', 'Coding'), ('TESTING', 'Testing'), ('COMMITTING', 'Committing'), ('PUBLISHING', 'Publishing')], max_length=15)),
                ('summary', models.CharField(blank=True, max_length=255)),
                ('diff', models.TextField(blank=True)),
                ('exit_code', models.IntegerField(blank=True, null=True)),
                ('test_output', models.TextField(blank=True)),
                ('error_message', models.TextField(blank=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('job', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='attempts', to='jobs.job')),
            ],
            options={
                'ordering': ['number'],
            },
        ),
        migrations.AddField(
            model_name='llmcall',
            name='attempt',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='llm_calls', to='jobs.jobattempt'),
        ),
        migrations.AddConstraint(
            model_name='jobattempt',
            constraint=models.UniqueConstraint(fields=('job', 'number'), name='unique_attempt_number_per_job'),
        ),
    ]
