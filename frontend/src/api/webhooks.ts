// /api/webhooks/deliveries/* (backend: apps.github_integration)
import { request, toQuery, type PaginatedResponse } from "@/api/client";

export interface WebhookDelivery {
  id: number;
  delivery_id: string;
  event: string;
  processed: boolean;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface WebhookDeliveryListParams {
  page?: number;
  pageSize?: number;
  processed?: "all" | "processed" | "unprocessed";
  q?: string;
  repository?: number;
}

/** Returns a plain list without `page`, a paginated response with it. */
export function listWebhookDeliveries(
  access: string,
  params: WebhookDeliveryListParams = {},
  signal?: AbortSignal,
) {
  let processed: string | undefined;
  if (params.processed === "processed") processed = "true";
  if (params.processed === "unprocessed") processed = "false";
  const query = toQuery({
    page: params.page,
    page_size: params.pageSize,
    processed,
    q: params.q,
    repository: params.repository,
  });
  return request<WebhookDelivery[] | PaginatedResponse<WebhookDelivery>>(
    `/api/webhooks/deliveries/${query}`,
    { token: access, signal },
  );
}

/** Same list, always shaped as a page so callers handle one type. */
export async function listWebhookDeliveriesPage(
  access: string,
  params: WebhookDeliveryListParams,
  signal?: AbortSignal,
): Promise<PaginatedResponse<WebhookDelivery>> {
  const res = await listWebhookDeliveries(access, params, signal);
  if (Array.isArray(res)) {
    return { count: res.length, next: null, previous: null, results: res };
  }
  return res;
}

export function getWebhookDelivery(access: string, id: number, signal?: AbortSignal) {
  return request<WebhookDelivery>(`/api/webhooks/deliveries/${id}/`, {
    token: access,
    signal,
  });
}
