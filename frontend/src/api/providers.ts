// /api/llm-providers/* (backend: apps.llm)
import { request } from "@/api/client";

export interface LLMProvider {
  id: number;
  name: string;
  base_url: string;
  model: string;
  input_price_per_million: string | null;
  output_price_per_million: string | null;
  is_default: boolean;
  api_key_last4: string;
  created_at: string;
}

export interface LLMProviderPayload {
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  input_price_per_million?: string | null;
  output_price_per_million?: string | null;
  is_default?: boolean;
}

export interface ProviderModelInfo {
  id: string;
  owned_by?: string;
  context_window?: number;
  input_price_per_million?: string;
  output_price_per_million?: string;
}

export interface ProviderModelsQuery {
  provider_id?: number;
  base_url?: string;
  api_key?: string;
}

export function listProviders(access: string, signal?: AbortSignal) {
  return request<LLMProvider[]>("/api/llm-providers/", { token: access, signal });
}

export function createProvider(access: string, payload: LLMProviderPayload) {
  return request<LLMProvider>("/api/llm-providers/", {
    method: "POST",
    body: payload,
    token: access,
  });
}

export function updateProvider(
  access: string,
  id: number,
  payload: Partial<LLMProviderPayload>,
) {
  return request<LLMProvider>(`/api/llm-providers/${id}/`, {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function deleteProvider(access: string, id: number) {
  return request<void>(`/api/llm-providers/${id}/`, { method: "DELETE", token: access });
}

export function listProviderModels(access: string, query: ProviderModelsQuery) {
  return request<{ models: ProviderModelInfo[] }>("/api/llm-providers/models/", {
    method: "POST",
    body: query,
    token: access,
  });
}

export function testProvider(access: string, id: number) {
  return request<{ ok: boolean; model: string; reply: string }>(
    `/api/llm-providers/${id}/test/`,
    { method: "POST", token: access },
  );
}
