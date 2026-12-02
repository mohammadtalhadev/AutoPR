from django.core.management.base import BaseCommand

from apps.jobs.tasks import refresh_pr_states


class Command(BaseCommand):
    help = "Refresh OPEN pull requests' states from GitHub."

    def handle(self, *args, **options):
        report = refresh_pr_states()
        for pr_id in report["updated"]:
            self.stdout.write(f"  Updated pull request {pr_id}")
        if not report["updated"]:
            self.stdout.write("  No pull request states changed.")
