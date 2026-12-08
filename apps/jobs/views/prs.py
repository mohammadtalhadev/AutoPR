from django.db.models import Count, Exists, OuterRef, Q
from rest_framework import status, viewsets
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.github_integration.errors import GitHubReauthRequired
from apps.github_integration.models import GitHubAccount

from ..models import Job, PRComment, PullRequest
from ..serializers import (
    PRCommentSerializer,
    PullRequestDetailSerializer,
    PullRequestListSerializer,
    PullRequestSerializer,
)
from ..services import refresh_open_prs_for_user
from ..tasks import _start_revision_job, evaluate_pr_comment_reason, refresh_one_pr
from .common import count_by


class PullRequestViewSet(viewsets.ReadOnlyModelViewSet):
    def get_queryset(self):
        prs = PullRequest.objects.filter(
            repository__owner=self.request.user
        ).select_related("repository")
        if self.action == "retrieve":
            prs = prs.prefetch_related(
                "jobs__repository", "jobs__pull_request", "comments"
            )
            return prs.order_by("-created_at")

        prs = prs.prefetch_related("jobs", "comments")
        params = self.request.query_params
        state = (params.get("state") or "").upper()
        if state in PullRequest.State.values:
            prs = prs.filter(state=state)
        if params.get("repository"):
            prs = prs.filter(repository_id=params["repository"])
        query = (params.get("q") or "").strip()
        if query:
            job_matches = Job.objects.filter(
                pull_request_id=OuterRef("pk"), task_title__icontains=query
            )
            search = (
                Q(repository__full_name__icontains=query)
                | Q(head_branch__icontains=query)
                | Exists(job_matches)
            )
            number = query.lstrip("#")
            if number.isdigit():
                search = search | Q(number=int(number))
            prs = prs.filter(search)
        return prs.order_by("-created_at")

    def get_serializer_class(self):
        if self.action == "retrieve":
            return PullRequestDetailSerializer
        if self.action == "list":
            return PullRequestListSerializer
        return PullRequestSerializer


class PullRequestCountsView(APIView):
    def get(self, request):
        prs = PullRequest.objects.filter(repository__owner=request.user)
        counts = count_by(prs, "state", PullRequest.State.values)
        rows = (
            prs.values("repository_id", "repository__full_name")
            .annotate(count=Count("id"))
            .order_by("-count", "repository__full_name")
        )
        counts["repos"] = [
            {
                "id": row["repository_id"],
                "full_name": row["repository__full_name"],
                "count": row["count"],
            }
            for row in rows
        ]
        return Response(counts)


class PullRequestRefreshView(APIView):
    def post(self, request):
        updated = refresh_open_prs_for_user(request.user, refresh_fn=refresh_one_pr)
        if GitHubAccount.objects.filter(
            user=request.user, token_rejected_at__isnull=False
        ).exists():
            raise GitHubReauthRequired()
        return Response({"updated": updated})


class PullRequestRetryCommentView(APIView):
    """Re-run the revision check for one PR comment and start a job if allowed."""

    ALREADY_TRIGGERED = "This comment already triggered a revision job."

    def post(self, request, pk):
        pr = get_object_or_404(
            PullRequest.objects.filter(repository__owner=request.user), pk=pk
        )
        raw_id = request.data.get("comment_id")
        try:
            comment_id = int(raw_id)
        except (TypeError, ValueError):
            comment_id = None
        if comment_id is None or isinstance(raw_id, bool):
            return Response(
                {"detail": "comment_id must be a valid integer."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        comment = pr.comments.filter(id=comment_id).first()
        if comment is None:
            return Response(
                {"detail": "Comment not found."}, status=status.HTTP_404_NOT_FOUND
            )
        if comment.status == PRComment.Status.QUEUED or comment.job_id is not None:
            return Response(
                {"detail": self.ALREADY_TRIGGERED}, status=status.HTTP_400_BAD_REQUEST
            )

        reason = evaluate_pr_comment_reason(pr, comment.author_login, comment.body)
        if reason is not None:
            if comment.ignore_reason != reason:
                comment.ignore_reason = reason
                comment.save(update_fields=["ignore_reason"])
            if reason == "revision job already running":
                code = status.HTTP_409_CONFLICT
            elif reason in ("daily job limit reached", "monthly plan quota reached"):
                code = status.HTTP_429_TOO_MANY_REQUESTS
            else:
                code = status.HTTP_400_BAD_REQUEST
            return Response({"detail": f"Cannot trigger revision: {reason}."}, status=code)

        original = Job.objects.filter(pull_request=pr).order_by("created_at").first()
        job = _start_revision_job(
            pr, comment.github_comment_id, comment.author_login, comment.body, original
        )
        if job is None:
            return Response(
                {"detail": self.ALREADY_TRIGGERED}, status=status.HTTP_409_CONFLICT
            )
        comment.refresh_from_db()
        return Response(
            {"comment": PRCommentSerializer(comment).data, "job_id": str(job.id)},
            status=status.HTTP_202_ACCEPTED,
        )
