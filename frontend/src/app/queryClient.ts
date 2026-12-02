import { QueryClient } from "@tanstack/react-query";
import { ApiError, callApiWithRefresh } from "@/api";
import { useAppStore } from "@/app/store";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        if (
          error instanceof ApiError &&
          [400, 401, 403, 404, 429].includes(error.status)
        ) {
          return false;
        }
        return failureCount < 1;
      },
    },
  },
});

export function callAppApi<T>(
  fn: (token: string, signal?: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return callApiWithRefresh(fn, {
    signal,
    onAuthFailure: () => {
      useAppStore.getState().clearSession();
      queryClient.clear();
    },
  });
}
