import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";

interface SetParamOptions {
  /** A value equal to this is removed from the URL instead of stored. */
  defaultValue?: string;
  /** Go back to page 1 (default true; ignored when setting "page" itself). */
  resetPage?: boolean;
  /** Replace the history entry instead of pushing a new one. */
  replace?: boolean;
}

/**
 * List-page state kept in the URL (?q=, ?page=, ?per_page= and filters),
 * so a filtered page survives reloads and can be shared as a link.
 */
export function useListUrlState<Size extends number>(
  pageSizes: readonly Size[],
  defaultPageSize: Size,
) {
  const [searchParams, setSearchParams] = useSearchParams();

  // The search box updates on every key press; queries use the debounced text.
  const urlQuery = searchParams.get("q") ?? "";
  const [searchInput, setSearchInput] = useState(urlQuery);
  const debouncedQuery = useDebouncedValue(searchInput, 250);
  useEffect(() => {
    setSearchInput(urlQuery);
  }, [urlQuery]);

  const rawPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const rawPageSize = Number(searchParams.get("per_page") ?? defaultPageSize);
  const pageSize = pageSizes.includes(rawPageSize as Size)
    ? (rawPageSize as Size)
    : defaultPageSize;

  /** Read `key`; return `fallback` when it is missing or not in `allowed`. */
  function getParam<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
    const value = searchParams.get(key);
    return allowed.includes(value as T) ? (value as T) : fallback;
  }

  function setParam(key: string, value: string | null, options: SetParamOptions = {}) {
    const { defaultValue, resetPage = true, replace = false } = options;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!value || value === defaultValue) {
          next.delete(key);
        } else {
          next.set(key, value);
        }
        if (resetPage && key !== "page") {
          next.delete("page");
        }
        return next;
      },
      { replace },
    );
  }

  function clearAll() {
    setSearchParams({});
  }

  return {
    searchParams,
    setSearchParams,
    searchInput,
    setSearchInput,
    debouncedQuery,
    page,
    pageSize,
    getParam,
    setParam,
    clearAll,
  };
}
