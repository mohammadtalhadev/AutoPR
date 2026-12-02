from django.core.management.base import BaseCommand

from apps.jobs.engine.sandbox.prune import prune_setup_cache


class Command(BaseCommand):
    help = (
        "Remove cached AutoPR setup images for repos with no job in "
        "--days (default 30). Never touches repos with a queued or "
        "running job."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--days",
            type=int,
            default=30,
            help=(
                "Repos with no job in this many days have their cached "
                "setup images removed (default 30)."
            ),
        )
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Report what would be removed without removing anything.",
        )

    def handle(self, *args, **options):
        report = prune_setup_cache(
            days=options["days"], dry_run=options["dry_run"]
        )
        for repo_id, tags in report["removed"].items():
            for tag in tags:
                action = "Would remove" if options["dry_run"] else "Removed"
                self.stdout.write(f"  {action} {tag} (repo {repo_id})")
        for repo_id, reason in report["skipped"].items():
            self.stdout.write(f"  Skipped repo {repo_id}: {reason}")
        if not report["removed"] and not report["skipped"]:
            self.stdout.write("  No cached setup images found.")
