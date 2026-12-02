import django.db.models.deletion
import apps.llm.models
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.CreateModel(
            name='LLMProvider',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(max_length=100)),
                ('base_url', models.URLField(default='https://api.groq.com/openai/v1', max_length=255, validators=[apps.llm.models.validate_base_url])),
                ('api_key', models.TextField()),
                ('api_key_last4', models.CharField(blank=True, default='', max_length=4)),
                ('model', models.CharField(default='llama-3.3-70b-versatile', max_length=100)),
                ('input_price_per_million', models.DecimalField(blank=True, decimal_places=2, max_digits=8, null=True)),
                ('output_price_per_million', models.DecimalField(blank=True, decimal_places=2, max_digits=8, null=True)),
                ('is_default', models.BooleanField(default=False)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('user', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='providers', to=settings.AUTH_USER_MODEL)),
            ],
            options={
                'ordering': ['-is_default', 'name'],
                'constraints': [models.UniqueConstraint(condition=models.Q(('is_default', True)), fields=('user',), name='unique_default_provider_per_user')],
            },
        ),
    ]
