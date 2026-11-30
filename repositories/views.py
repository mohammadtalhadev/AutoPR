from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from github_integration.client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_repo_file,
    list_issues,
    list_repo_contents,
    list_repos,
)
from sandbox.prune import clear_repo_cache
from sandbox.runner import SandboxError

from .models import Repository
from .serializers import RepositorySerializer
from .services import (
    DETECT_MARKERS,
    delete_repo_webhook_record,
    detect_repository_config,
    get_github_token,
    install_repo_webhook,
    sync_user_repositories,
)


class RepositoryViewSet(
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    viewsets.GenericViewSet,
):
    serializer_class = RepositorySerializer
    permission_classes = [IsAuthenticated]
    _DETECT_MARKERS = DETECT_MARKERS

    def get_queryset(self):
        qs = Repository.objects.filter(owner=self.request.user)
        if getattr(self, "action", None) == "list":
            qs = qs.defer("baseline_output")
        return qs

    def _github_token(self):
        return get_github_token(self.request.user)

    def perform_update(self, serializer):
        was_enabled = serializer.instance.enabled
        repo = serializer.save()
        if not was_enabled and repo.enabled and repo.webhook_id is None:
            self._install_webhook(repo)
        elif was_enabled and not repo.enabled and repo.webhook_id is not None:
            self._delete_webhook(repo)

    def _delete_webhook(self, repo):
        delete_repo_webhook_record(
            repo,
            self._github_token(),
            delete_webhook=delete_repo_webhook,
        )

    def _install_webhook(self, repo):
        install_repo_webhook(
            repo,
            self._github_token(),
            create_webhook=create_repo_webhook,
        )

    @action(detail=True, methods=["post"], url_path="reinstall-webhook")
    def reinstall_webhook(self, request, pk=None):
        repo = self.get_object()
        if not repo.enabled:
            return Response(
                {"detail": "Enable this repo first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if repo.webhook_id is not None:
            self._delete_webhook(repo)
        self._install_webhook(repo)
        return Response(RepositorySerializer(repo).data)

    @action(detail=True, methods=["get"], url_path="detect-config")
    def detect_config(self, request, pk=None):
        repo = self.get_object()
        token = self._github_token()
        if token is None:
            return Response(
                {"detail": "GitHub is not connected. Connect it first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            payload = detect_repository_config(
                repo,
                token,
                fetch_file=get_repo_file,
                list_contents=list_repo_contents,
            )
        except GitHubError as exc:
            return Response(
                {"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY
            )
        return Response(payload)

    @action(detail=False, methods=["post"], url_path="sync")
    def sync(self, request):
        token = self._github_token()
        if token is None:
            return Response(
                {"detail": "GitHub is not connected. Connect it first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            github_repos = list_repos(token)
        except GitHubError as exc:
            return Response(
                {"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY
            )
        sync_user_repositories(request.user, github_repos)
        queryset = self.get_queryset()
        return Response(
            {
                "count": queryset.count(),
                "repositories": RepositorySerializer(queryset, many=True).data,
            }
        )

    @action(detail=True, methods=["post"], url_path="clear-cache")
    def clear_cache(self, request, pk=None):
        repo = self.get_object()
        try:
            result = clear_repo_cache(repo)
        except SandboxError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(result)

    @action(detail=True, methods=["get"])
    def issues(self, request, pk=None):
        repo = self.get_object()
        token = self._github_token()
        if token is None:
            return Response(
                {"detail": "GitHub is not connected. Connect it first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            items = list_issues(token, repo.full_name)
        except GitHubError as exc:
            return Response(
                {"detail": str(exc)}, status=status.HTTP_502_BAD_GATEWAY
            )
        return Response(
            [
                {
                    "number": issue["number"],
                    "title": issue["title"],
                    "labels": [label["name"] for label in issue.get("labels", [])],
                    "author": (issue.get("user") or {}).get("login", ""),
                    "created_at": issue["created_at"],
                    "body": issue.get("body") or "",
                    "html_url": issue["html_url"],
                }
                for issue in items
            ]
        )
