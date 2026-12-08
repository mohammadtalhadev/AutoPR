// Low-level HTTP client: base URL, errors, JWT storage and refresh.

// The Vite dev/preview servers run on 5173/4173 and talk to Django on 8000.
// Anywhere else the SPA is served by Django itself, on the same origin.
const isViteServer =
  typeof window !== "undefined" &&
  (window.location.port === "5173" || window.location.port === "4173");
const defaultApiUrl =
  typeof window === "undefined" || isViteServer
    ? "http://127.0.0.1:8000"
    : window.location.origin;

export const API_URL = import.meta.env.VITE_API_URL || defaultApiUrl;

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface TokenPair {
  access: string;
  refresh: string;
}

export class ApiError extends Error {
  status: number;
  fieldErrors?: Record<string, string>;
  /** Machine-readable error code from the backend, when it sends one. */
  code?: string;

  constructor(
    status: number,
    message: string,
    fieldErrors?: Record<string, string>,
    code?: string,
  ) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
    this.code = code;
  }
}

/** Enabling a repo needs commands that could not be auto-detected. */
export function isConfigRequiredError(err: unknown): boolean {
  return err instanceof ApiError && err.code === "config_required";
}

/** GitHub rejected the stored token: the user must reconnect GitHub. */
export function isGitHubReauthError(err: unknown): boolean {
  return err instanceof ApiError && err.code === "github_reauth_required";
}

export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.message.includes("No active account found")) {
      return "Wrong email or password. Check both and try again.";
    }
    return err.message;
  }
  if (err instanceof TypeError) {
    return "Cannot reach the AutoPR backend on port 8000. Start Django/Daphne and retry.";
  }
  return "Something went wrong. Please try again.";
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
}

/** Turn a DRF error body into one message plus per-field messages. */
function readErrors(status: number, data: unknown): ApiError {
  let message = `Request failed (${status})`;
  const fieldErrors: Record<string, string> = {};
  if (typeof data !== "object" || data === null) {
    return new ApiError(status, message);
  }
  const body = data as Record<string, unknown>;
  const code = typeof body.code === "string" ? body.code : undefined;
  for (const [key, value] of Object.entries(body)) {
    if (key === "code") continue;
    if (Array.isArray(value) && typeof value[0] === "string") {
      fieldErrors[key] = value[0];
    } else if (typeof value === "string") {
      fieldErrors[key] = value;
    }
  }
  const firstFieldError = Object.values(fieldErrors)[0];
  if (typeof body.detail === "string") {
    message = body.detail;
  } else if (firstFieldError) {
    message = firstFieldError;
  }
  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  return new ApiError(status, message, hasFieldErrors ? fieldErrors : undefined, code);
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${API_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw readErrors(res.status, data);
  }
  return data as T;
}

type QueryValue = string | number | boolean | null | undefined;

/**
 * Build "?a=1&b=2" from filters. Empty values, `false`, and "all" filters are
 * left out; `true` becomes "1".
 */
export function toQuery(params: Record<string, QueryValue>): string {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === false) continue;
    const text = value === true ? "1" : String(value).trim();
    if (text === "" || text.toLowerCase() === "all") continue;
    qs.set(key, text);
  }
  const query = qs.toString();
  return query ? `?${query}` : "";
}

// ------------------------------------------------------------ JWT storage

const ACCESS_KEY = "autopr_access";
const REFRESH_KEY = "autopr_refresh";

export function saveTokens(tokens: TokenPair): void {
  localStorage.setItem(ACCESS_KEY, tokens.access);
  localStorage.setItem(REFRESH_KEY, tokens.refresh);
}

export function loadTokens(): TokenPair | null {
  const access = localStorage.getItem(ACCESS_KEY);
  const refresh = localStorage.getItem(REFRESH_KEY);
  if (!access || !refresh) return null;
  return { access, refresh };
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}

// ----------------------------------------------------------- token refresh

type RefreshResponse = { access: string; refresh?: string };

export function refreshAccess(refresh: string) {
  return request<RefreshResponse>("/api/auth/token/refresh/", {
    method: "POST",
    body: { refresh },
  });
}

// Several requests can hit a 401 at once; they all wait on one refresh call.
let refreshPromise: Promise<RefreshResponse> | null = null;

export function refreshAccessSingleFlight(refresh: string): Promise<RefreshResponse> {
  if (!refreshPromise) {
    refreshPromise = refreshAccess(refresh).finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/** Run `fn` with the stored access token, refreshing it once on a 401. */
export async function callApiWithRefresh<T>(
  fn: (token: string, signal?: AbortSignal) => Promise<T>,
  options?: { signal?: AbortSignal; onAuthFailure?: () => void },
): Promise<T> {
  const tokens = loadTokens();
  if (!tokens) throw new ApiError(401, "Not logged in");
  try {
    return await fn(tokens.access, options?.signal);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) {
      throw err;
    }
  }
  try {
    const refreshed = await refreshAccessSingleFlight(tokens.refresh);
    saveTokens({ access: refreshed.access, refresh: refreshed.refresh ?? tokens.refresh });
    return await fn(refreshed.access, options?.signal);
  } catch {
    clearTokens();
    options?.onAuthFailure?.();
    throw new ApiError(401, "Your session expired. Please log in again.");
  }
}
