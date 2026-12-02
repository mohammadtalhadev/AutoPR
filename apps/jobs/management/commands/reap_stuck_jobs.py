from django.core.management.base import BaseCommand

from apps.jobs.tasks import reap_stuck_jobs


class Command(BaseCommand):
    help = (
        "Mark RUNNING jobs with no event in STUCK_JOB_MINUTES as FAILED "
        "and remove stale workspace temp dirs."
    )

    def handle(self, *args, **options):
        report = reap_stuck_jobs()
        for job_id in report["reaped"]:
            self.stdout.write(f"  Reaped stuck job {job_id}")
        for path in report["workspaces_removed"]:
            self.stdout.write(f"  Removed stale workspace {path}")
        if not report["reaped"] and not report["workspaces_removed"]:
            self.stdout.write("  No stuck jobs or stale workspaces found.")
