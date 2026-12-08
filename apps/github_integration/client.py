import base64

import requests
from django.conf import settings

GITHUB_API = "https://api.github.com"
TIMEOUT = 10
BOT_COMMENT_MARKER = "<!-- autopr-bot -->"


REAUTH_MESSAGE = (
    "GitHub access was revoked or has expired. Reconnect GitHub to continue."
)


class GitHubError(Exception):
    def __init__(self, message, status=0):
        super().__init__(message)
        self.status = status

    @property
    def token_rejected(self):
        """GitHub refused the stored OAuth token (revoked or invalid)."""
        return self.status == 401


def _request(method, url, token=None, **kwargs):
    headers = {"Accept": "application/vnd.github+json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    try:
        response = requests.request(
            method, url, headers=headers, timeout=TIMEOUT, **kwargs
        )
    except requests.RequestException as exc:
        raise GitHubError(f"Could not reach GitHub: {exc}", status=0) from exc
    if response.status_code >= 400:
        detail = ""
        try:
            detail = response.json().get("message", "")
        except ValueError:
            detail = response.text[:200]
        raise GitHubError(
            f"GitHub answered {response.status_code}: {detail or response.reason}",
            status=response.status_code,
        )
    return response


def exchange_code_for_token(code, redirect_uri=None):
    try:
        response = requests.post(
            "https://github.com/login/oauth/access_token",
            data={
                "client_id": settings.GITHUB_CLIENT_ID,
                "client_secret": settings.GITHUB_CLIENT_SECRET,
                "code": code,
                "redirect_uri": redirect_uri or settings.GITHUB_REDIRECT_URI,
            },
            headers={"Accept": "application/json"},
            timeout=TIMEOUT,
        )
    except requests.RequestException as exc:
        raise GitHubError(f"Could not reach GitHub: {exc}", status=0) from exc
    try:
        data = response.json()
    except ValueError:
        raise GitHubError(
            f"GitHub answered {response.status_code} with no JSON body.",
            status=response.status_code,
        ) from None
    if "access_token" not in data:
        error_desc = data.get("error_description", data.get("error", "unknown"))
        raise GitHubError(
            f"GitHub refused the code: {error_desc}",
            status=response.status_code,
        )
    return data["access_token"], data.get("scope", "")


def get_user(token):
    return _request("GET", f"{GITHUB_API}/user", token).json()


def get_user_emails(token):
    return _request("GET", f"{GITHUB_API}/user/emails", token).json()


def pick_verified_email(emails):
    if not isinstance(emails, list):
        return ""
    for entry in emails:
        if (
            isinstance(entry, dict)
            and entry.get("verified")
            and entry.get("primary")
            and entry.get("email")
        ):
            return entry["email"].strip()
    for entry in emails:
        if isinstance(entry, dict) and entry.get("verified") and entry.get("email"):
            return entry["email"].strip()
    return ""


def list_repos(token):
    repos = []
    url = f"{GITHUB_API}/user/repos?per_page=100&sort=updated"
    while url:
        response = _request("GET", url, token)
        repos.extend(response.json())
        url = response.links.get("next", {}).get("url")
    return repos


def list_issues(token, full_name):
    response = _request(
        "GET",
        f"{GITHUB_API}/repos/{full_name}/issues?state=open&per_page=100",
        token,
    )
    return [issue for issue in response.json() if "pull_request" not in issue]


def create_pull_request(token, full_name, head, base, title, body):
    data = _request(
        "POST",
        f"{GITHUB_API}/repos/{full_name}/pulls",
        token,
        json={"title": title, "body": body, "head": head, "base": base},
    ).json()
    return {"number": data["number"], "url": data["html_url"], "state": data["state"]}


def get_collaborator_permission(token, full_name, login):
    data = _request(
        "GET",
        f"{GITHUB_API}/repos/{full_name}/collaborators/{login}/permission",
        token,
    ).json()
    return data.get("permission", "none")


def post_pr_comment(token, full_name, number, body):
    return _request(
        "POST",
        f"{GITHUB_API}/repos/{full_name}/issues/{number}/comments",
        token,
        json={"body": body},
    ).json()


def create_repo_webhook(token, full_name, url, secret):
    return _request(
        "POST",
        f"{GITHUB_API}/repos/{full_name}/hooks",
        token,
        json={
            "name": "web",
            "active": True,
            "events": [
                "issue_comment",
                "pull_request",
                "pull_request_review",
                "pull_request_review_comment",
            ],
            "config": {
                "url": url,
                "content_type": "json",
                "secret": secret,
                "insecure_ssl": "0",
            },
        },
    ).json()


def delete_repo_webhook(token, full_name, hook_id):
    try:
        _request("DELETE", f"{GITHUB_API}/repos/{full_name}/hooks/{hook_id}", token)
    except GitHubError as exc:
        if exc.status == 404:
            return
        raise


def revoke_oauth_token(token):
    credentials = base64.b64encode(
        f"{settings.GITHUB_CLIENT_ID}:{settings.GITHUB_CLIENT_SECRET}".encode()
    ).decode()
    try:
        response = requests.delete(
            f"{GITHUB_API}/applications/{settings.GITHUB_CLIENT_ID}/token",
            headers={
                "Accept": "application/vnd.github+json",
                "Authorization": f"Basic {credentials}",
            },
            json={"access_token": token},
            timeout=TIMEOUT,
        )
    except requests.RequestException as exc:
        raise GitHubError(f"Could not reach GitHub: {exc}", status=0) from exc
    if response.status_code == 404:
        return
    if response.status_code >= 400:
        detail = ""
        try:
            detail = response.json().get("message", "")
        except ValueError:
            detail = response.text[:200]
        raise GitHubError(
            f"GitHub answered {response.status_code}: {detail or response.reason}",
            status=response.status_code,
        )


def get_repo_file(token, full_name, path):
    try:
        data = _request(
            "GET", f"{GITHUB_API}/repos/{full_name}/contents/{path}", token
        ).json()
    except GitHubError as exc:
        if exc.status == 404:
            return None
        raise
    content = data.get("content") or ""
    if not content:
        return ""
    return base64.b64decode(content).decode("utf-8", errors="replace")


def list_repo_contents(token, full_name, path=""):
    clean_path = path.strip("/")
    url = f"{GITHUB_API}/repos/{full_name}/contents"
    if clean_path:
        url = f"{url}/{clean_path}"
    try:
        data = _request("GET", url, token).json()
    except GitHubError as exc:
        if exc.status in (404, 409):
            return []
        raise
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    if isinstance(data, dict):
        return [data]
    return []


def get_issue(token, full_name, number):
    data = _request(
        "GET", f"{GITHUB_API}/repos/{full_name}/issues/{number}", token
    ).json()
    if "pull_request" in data:
        raise GitHubError(f"#{number} is a pull request, not an issue.", status=400)
    return {
        "number": data["number"],
        "title": data["title"],
        "body": data.get("body") or "",
        "labels": [label["name"] for label in data.get("labels", [])],
        "author": data["user"]["login"],
    }


def get_pull_request(token, full_name, number):
    data = _request(
        "GET",
        f"{GITHUB_API}/repos/{full_name}/pulls/{number}",
        token,
    ).json()
    return {
        "number": data["number"],
        "url": data["html_url"],
        "state": data["state"],
        "merged": bool(data.get("merged")),
    }

