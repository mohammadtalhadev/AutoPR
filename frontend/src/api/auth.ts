// /api/auth/*, /api/github/* and /api/contact/ (backend: apps.accounts, apps.github_integration)
import { request, type TokenPair } from "@/api/client";

export interface User {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  plan?: "FREE" | "PRO" | "TEAM";
  email_verified?: boolean;
  has_usable_password?: boolean;
  is_staff?: boolean;
  date_joined: string;
  github_connected: boolean;
  github_login: string | null;
  github_avatar: string | null;
  /** GitHub refused the stored token; the user must reconnect GitHub. */
  github_reauth_required?: boolean;
}

type Detail = { detail: string };

export function login(email: string, password: string) {
  return request<TokenPair>("/api/auth/token/", {
    method: "POST",
    body: { email, password },
  });
}

export function register(email: string, password: string, firstName: string) {
  return request<User>("/api/auth/register/", {
    method: "POST",
    body: { email, password, first_name: firstName },
  });
}

export function fetchMe(access: string, signal?: AbortSignal) {
  return request<User>("/api/auth/me/", { token: access, signal });
}

export function updateMe(access: string, payload: { first_name?: string; last_name?: string }) {
  return request<Pick<User, "first_name" | "last_name">>("/api/auth/me/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

/** Send `password` for password accounts, `confirm_email` for GitHub-only ones. */
export function deleteAccount(
  access: string,
  payload: { password?: string; confirm_email?: string },
) {
  return request<void>("/api/auth/me/", { method: "DELETE", body: payload, token: access });
}

export function changePassword(
  access: string,
  payload: { old_password?: string; new_password: string },
) {
  return request<Detail>("/api/auth/change-password/", {
    method: "POST",
    body: payload,
    token: access,
  });
}

export function requestPasswordReset(email: string) {
  return request<Detail>("/api/auth/password-reset/", { method: "POST", body: { email } });
}

export function confirmPasswordReset(payload: {
  uid: string;
  token: string;
  new_password: string;
}) {
  return request<Detail>("/api/auth/password-reset-confirm/", {
    method: "POST",
    body: payload,
  });
}

export function sendVerificationEmail(access: string) {
  return request<Detail>("/api/auth/verify-email/", {
    method: "POST",
    body: {},
    token: access,
  });
}

export function confirmVerifyEmail(payload: { uid: string; token: string }) {
  return request<Detail>("/api/auth/verify-email-confirm/", {
    method: "POST",
    body: payload,
  });
}

// ----------------------------------------------------------------- GitHub

export function githubAuthStart(mode: "login" | "signup" = "signup") {
  return request<{ authorize_url: string }>(
    `/api/github/auth/?mode=${encodeURIComponent(mode)}`,
  );
}

export function exchangeGitHubAuthCode(code: string) {
  return request<TokenPair>("/api/auth/github/exchange/", {
    method: "POST",
    body: { code },
  });
}

/** Start linking GitHub. `returnTo` is the app path to come back to. */
export function githubConnect(access: string, returnTo?: string) {
  const query = returnTo ? `?return_to=${encodeURIComponent(returnTo)}` : "";
  return request<{ authorize_url: string }>(`/api/github/connect/${query}`, {
    token: access,
  });
}

export function disconnectGithub(access: string) {
  return request<void>("/api/github/connection/", { method: "DELETE", token: access });
}

// ---------------------------------------------------------------- contact

export interface ContactPayload {
  name: string;
  email: string;
  topic: "pro" | "team" | "support" | "security";
  message: string;
}

export function submitContact(payload: ContactPayload) {
  return request<{ id: number; detail: string }>("/api/contact/", {
    method: "POST",
    body: payload,
  });
}
