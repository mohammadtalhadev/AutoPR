from rest_framework import status
from rest_framework.exceptions import APIException

from .client import REAUTH_MESSAGE


class GitHubReauthRequired(APIException):
    """GitHub refused the stored token; the user must reconnect GitHub."""

    # 409, not 401: the SPA treats a 401 as an expired AutoPR session.
    status_code = status.HTTP_409_CONFLICT
    default_code = "github_reauth_required"

    def __init__(self):
        super().__init__(
            detail={"detail": REAUTH_MESSAGE, "code": self.default_code}
        )
