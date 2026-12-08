from django.core.cache import cache
from django.db.models import Case, Count, F, IntegerField, Q, Value, When
from rest_framework import status, viewsets
from rest_framework.exceptions import APIException
from rest_framework.generics import get_object_or_404
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.github_integration.client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_repo_file,
    list_issues,
    list_repo_contents,
    list_repos,
)
from apps.github_integration.errors import GitHubReauthRequired
from apps.github_integration.models import GitHubAccount
from apps.jobs.engine.sandbox.prune import clear_repo_cache
from apps.jobs.engine.sandbox.runner import SandboxError

from .models import Repository
from .serializers import RepositorySerializer
from .services import (
    delete_repo_webhook_record,
    detect_repository_config,
    get_github_token,
    install_repo_webhook,
    sync_user_repositories,
)


class GitHubNotConnected(APIException):
    status_code = status.HTTP_400_BAD_REQUEST
    default_detail = "GitHub is not connected. Connect it first."


class GitHubUnavailable(APIException):
    status_code = status.HTTP_502_BAD_GATEWAY
    default_detail = "GitHub request failed."


class RepoConfigRequired(APIException):
    """Enabling needs commands, and none could be detected from the repo."""

    status_code = status.HTTP_400_BAD_REQUEST
    default_code = "config_required"

    def __init__(self, full_name):
        super().__init__(
            detail={
                "detail": (
                    f"Could not auto-detect how to build and test {full_name}. "
                    "Set the setup and test commands manually, then enable it."
                ),
                "code": self.default_code,
            }
        )


def github_failure(exc, user):
    """The API error for a failed GitHub call."""
    if exc.token_rejected:
        GitHubAccount.flag_token_rejected(user.id)
        return GitHubReauthRequired()
    return GitHubUnavailable(str(exc))


# ---------------------------------------------------------------- helpers


def require_github_token(user):
    token = get_github_token(user)
    if token is None:
        raise GitHubNotConnected()
    return token


def get_user_repo(request, pk):
    return get_object_or_404(Repository.objects.filter(owner=request.user), pk=pk)


def repos_with_job_counts(user):
    """The user's repos with job totals and pass counts attached."""
    return (
        Repository.objects.filter(owner=user)
        .defer("baseline_output")
        .annotate(
            job_total=Count("jobs"),
            job_succeeded=Count("jobs", filter=Q(jobs__status="SUCCEEDED")),
            job_finished=Count(
                "jobs", filter=Q(jobs__status__in=("SUCCEEDED", "FAILED"))
            ),
        )
    )


def install_webhook(user, repo):
    install_repo_webhook(repo, get_github_token(user), create_webhook=create_repo_webhook)


def delete_webhook(user, repo):
    delete_repo_webhook_record(
        repo, get_github_token(user), delete_webhook=delete_repo_webhook
    )


# ------------------------------------------------------------------ views


class RepositoryViewSet(viewsets.ReadOnlyModelViewSet):
    """List, read and update (PATCH) the user's repositories."""

    request: Request  # DRF's Request, not Django's HttpRequest
    serializer_class = RepositorySerializer

    def get_queryset(self):
        if self.action != "list":
            return Repository.objects.filter(owner=self.request.user)

        repos = repos_with_job_counts(self.request.user)
        params = self.request.query_params
        status_filter = (params.get("status") or "").lower()
        if status_filter == "enabled":
            repos = repos.filter(enabled=True)
        elif status_filter == "disabled":
            repos = repos.filter(enabled=False)
        language = params.get("language") or ""
        if language and language.lower() != "all":
            repos = repos.filter(language=language)
        query = (params.get("q") or "").strip()
        if query:
            repos = repos.filter(
                Q(full_name__icontains=query) | Q(language__icontains=query)
            )

        sort_by = params.get("sort") or ""
        if sort_by == "enabled":
            repos = repos.order_by("-enabled", "-job_total", "name")
        elif sort_by == "jobs":
            repos = repos.order_by("-job_total", "name")
        elif sort_by == "synced":
            repos = repos.order_by(F("last_synced_at").desc(nulls_last=True), "name")
        elif sort_by == "lowest_pass":
            pass_pct = Case(
                When(
                    job_finished__gt=0,
                    then=(100 * F("job_succeeded")) / F("job_finished"),
                ),
                default=Value(999),
                output_field=IntegerField(),
            )
            repos = repos.annotate(pass_pct=pass_pct).order_by("pass_pct", "name")
        elif sort_by == "name":
            repos = repos.order_by("name")
        return repos

    def partial_update(self, request, pk=None):
        """Turning `enabled` on installs the GitHub webhook; off removes it.

        Enabling a repo with no setup or test command first auto-detects them
        from the repo's files. If nothing is detected, the repo stays
        disabled and the response asks for the commands (code
        "config_required").
        """
        repo = self.get_object()
        was_enabled = repo.enabled
        serializer = self.get_serializer(repo, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        fields = serializer.validated_data
        detected = None
        if not was_enabled and fields.get("enabled") is True:
            setup = fields.get("setup_command", repo.setup_command)
            test = fields.get("test_command", repo.test_command)
            if not setup.strip() and not test.strip():
                detected = self._detect_config(request.user, repo)
        extra = {}
        if detected is not None:
            extra = {
                "setup_command": detected["setup_command"],
                "test_command": detected["test_command"],
            }
            if detected["docker_image"]:
                extra["docker_image"] = detected["docker_image"]
        repo = serializer.save(**extra)
        if not was_enabled and repo.enabled and repo.webhook_id is None:
            install_webhook(request.user, repo)
        elif was_enabled and not repo.enabled and repo.webhook_id is not None:
            delete_webhook(request.user, repo)
        data = dict(self.get_serializer(repo).data)
        if detected is not None:
            data["auto_detected"] = {
                "stack": detected["detected"],
                "file": detected["file"],
            }
        return Response(data)

    @staticmethod
    def _detect_config(user, repo):
        token = require_github_token(user)
        try:
            detected = detect_repository_config(
                repo, token, fetch_file=get_repo_file, list_contents=list_repo_contents
            )
        except GitHubError as exc:
            raise github_failure(exc, user)
        if not detected["detected"]:
            raise RepoConfigRequired(repo.full_name)
        return detected


class RepositorySummaryView(APIView):
    def get(self, request):
        repos = Repository.objects.filter(owner=request.user)
        counts = repos.aggregate(
            total=Count("id"),
            enabled=Count("id", filter=Q(enabled=True)),
            with_webhook=Count("id", filter=Q(webhook_id__isnull=False)),
        )
        language_rows = (
            repos.exclude(language="")
            .values("language")
            .annotate(count=Count("id"))
            .order_by("-count", "language")
        )
        counts["languages"] = [
            {"language": row["language"], "count": row["count"]}
            for row in language_rows
        ]
        return Response(counts)


class RepositorySyncView(APIView):
    """Pull the user's repository list from GitHub."""

    def post(self, request):
        token = require_github_token(request.user)
        try:
            github_repos = list_repos(token)
        except GitHubError as exc:
            raise github_failure(exc, request.user)
        sync_user_repositories(request.user, github_repos)
        repos = repos_with_job_counts(request.user)
        return Response(
            {
                "count": repos.count(),
                "repositories": RepositorySerializer(repos, many=True).data,
            }
        )


class RepositoryReinstallWebhookView(APIView):
    def post(self, request, pk):
        repo = get_user_repo(request, pk)
        if not repo.enabled:
            return Response(
                {"detail": "Enable this repo first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if repo.webhook_id is not None:
            delete_webhook(request.user, repo)
        install_webhook(request.user, repo)
        return Response(RepositorySerializer(repo).data)


class RepositoryDetectConfigView(APIView):
    """Guess the setup/test commands and Docker image from the repo's files."""

    def get(self, request, pk):
        repo = get_user_repo(request, pk)
        token = require_github_token(request.user)
        try:
            payload = detect_repository_config(
                repo, token, fetch_file=get_repo_file, list_contents=list_repo_contents
            )
        except GitHubError as exc:
            raise github_failure(exc, request.user)
        return Response(payload)


class RepositoryClearCacheView(APIView):
    def post(self, request, pk):
        repo = get_user_repo(request, pk)
        try:
            result = clear_repo_cache(repo)
        except SandboxError as exc:
            return Response(
                {"detail": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE
            )
        return Response(result)


class RepositoryIssuesView(APIView):
    """Open issues of the repo, cached for two minutes unless ?refresh=1."""

    def get(self, request, pk):
        repo = get_user_repo(request, pk)
        token = require_github_token(request.user)
        created_ts = 0
        if repo.created_at:
            created_ts = int(repo.created_at.timestamp() * 1_000_000)
        cache_key = f"repo_issues:{repo.pk}:{created_ts}"
        if request.query_params.get("refresh") != "1":
            cached = cache.get(cache_key)
            if cached is not None:
                return Response(cached)

        try:
            items = list_issues(token, repo.full_name)
        except GitHubError as exc:
            raise github_failure(exc, request.user)
        issues = []
        for issue in items:
            issues.append(
                {
                    "number": issue["number"],
                    "title": issue["title"],
                    "labels": [label["name"] for label in issue.get("labels", [])],
                    "author": (issue.get("user") or {}).get("login", ""),
                    "created_at": issue["created_at"],
                    "body": issue.get("body") or "",
                    "html_url": issue["html_url"],
                }
            )
        cache.set(cache_key, issues, timeout=120)
        return Response(issues)
