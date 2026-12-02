import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  createProvider,
  deleteProvider,
  friendlyError,
  listProviderModels,
  testProvider,
  updateProvider,
} from "@/api";
import type {
  LLMProvider,
  ProviderModelInfo,
  ProviderModelsQuery,
  UsageResponse,
  WorkspaceLimitsResponse,
} from "@/api";
import {
  CloseIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  PlusIcon,
  SparkIcon,
  TrashIcon,
} from "@/components/ui/Icons";
import Modal from "@/components/ui/Modal";
import { formatCompactNumber, timeAgo } from "@/utils/format";
import { ownKeyAllowance, planName, platformModelIds } from "@/utils/planLimits";

const MAX_LISTED_MODELS = 300;

function modelMeta(m: ProviderModelInfo): string {
  const parts: string[] = [];
  if (m.context_window) parts.push(`${Math.round(m.context_window / 1000)}k ctx`);
  if (m.input_price_per_million && m.output_price_per_million) {
    parts.push(`$${m.input_price_per_million} / $${m.output_price_per_million}`);
  }
  return parts.join(" · ");
}

interface ProvidersProps {
  providers: LLMProvider[];
  usage: UsageResponse | null;
  limits?: WorkspaceLimitsResponse | null;
  loading: boolean;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onRefresh: () => Promise<void>;
}

interface ProviderPreset {
  id: string;
  label: string;
  tagline: string;
  name: string;
  base_url: string;
  model: string;
  input_price: string;
  output_price: string;
}

interface StoredTestMeta {
  ok: boolean;
  at: string;
  latencyMs: number;
  text: string;
}

const TEST_META_STORAGE_KEY = "autopr_provider_tests";

function loadTestMeta(): Record<number, StoredTestMeta> {
  try {
    const raw = localStorage.getItem(TEST_META_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Record<number, StoredTestMeta>) : {};
  } catch {
    return {};
  }
}

function saveTestMeta(next: Record<number, StoredTestMeta>): void {
  try {
    localStorage.setItem(TEST_META_STORAGE_KEY, JSON.stringify(next));
  } catch {
  }
}

function formatTestStamp(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const time = date.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  return sameDay
    ? `Today ${time}`
    : `${date.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

const PRESETS: ProviderPreset[] = [
  {
    id: "groq",
    label: "Groq",
    tagline: "Fast LPU inference · gpt-oss-120b",
    name: "Groq",
    base_url: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    input_price: "0.15",
    output_price: "0.60",
  },
  {
    id: "openai",
    label: "OpenAI",
    tagline: "GPT-4o / GPT-4o mini",
    name: "OpenAI",
    base_url: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    input_price: "0.15",
    output_price: "0.60",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    tagline: "Multi-model unified router",
    name: "OpenRouter",
    base_url: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-3.5-sonnet",
    input_price: "3.00",
    output_price: "15.00",
  },
  {
    id: "ollama",
    label: "Ollama",
    tagline: "Self-hosted local OpenAI API",
    name: "Ollama",
    base_url: "http://localhost:11434/v1",
    model: "qwen2.5-coder:32b",
    input_price: "0.00",
    output_price: "0.00",
  },
  {
    id: "custom",
    label: "Custom",
    tagline: "Any OpenAI-compatible HTTPS API",
    name: "Custom Provider",
    base_url: "https://",
    model: "",
    input_price: "",
    output_price: "",
  },
];

export default function Providers({
  providers,
  usage,
  limits = null,
  loading,
  callApi,
  onRefresh,
}: ProvidersProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<LLMProvider | null>(null);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.groq.com/openai/v1");
  const [model, setModel] = useState("openai/gpt-oss-120b");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [inputPrice, setInputPrice] = useState("");
  const [outputPrice, setOutputPrice] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [modelList, setModelList] = useState<ProviderModelInfo[] | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [pricesFromProvider, setPricesFromProvider] = useState(false);

  const [saving, setSaving] = useState(false);
  const [drawerTesting, setDrawerTesting] = useState(false);
  const [drawerTestResult, setDrawerTestResult] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [testMetaById, setTestMetaById] = useState<
    Record<number, StoredTestMeta>
  >(() => loadTestMeta());
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LLMProvider | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [fixingPriceId, setFixingPriceId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  function openPreset(preset: ProviderPreset) {
    setEditing(null);
    setName(preset.name);
    setBaseUrl(preset.base_url);
    setModel(preset.model);
    setApiKey("");
    setShowKey(false);
    setInputPrice(preset.input_price);
    setOutputPrice(preset.output_price);
    setIsDefault(providers.length === 0);
    setFormError(null);
    setDrawerTestResult(null);
    resetModelPicker();
    setDrawerOpen(true);
  }

  function openEdit(provider: LLMProvider) {
    setEditing(provider);
    setName(provider.name);
    setBaseUrl(provider.base_url);
    setModel(provider.model);
    setApiKey("");
    setShowKey(false);
    setInputPrice(provider.input_price_per_million ?? "");
    setOutputPrice(provider.output_price_per_million ?? "");
    setIsDefault(provider.is_default);
    setFormError(null);
    setDrawerTestResult(null);
    resetModelPicker();
    setDrawerOpen(true);
  }

  function resetModelPicker() {
    setModelList(null);
    setModelsError(null);
    setModelQuery("");
    setPricesFromProvider(false);
  }

  // A saved key is only reused for the URL it was saved with; otherwise the user must type it.
  const canLoadModels =
    baseUrl.trim() !== "" &&
    (apiKey.trim() !== "" ||
      (editing !== null && baseUrl.trim().replace(/\/+$/, "") === editing.base_url.replace(/\/+$/, "")));

  const filteredModels = useMemo(() => {
    if (!modelList) return [];
    const q = modelQuery.trim().toLowerCase();
    const matches = q ? modelList.filter((m) => m.id.toLowerCase().includes(q)) : modelList;
    return matches.slice(0, MAX_LISTED_MODELS);
  }, [modelList, modelQuery]);

  async function handleLoadModels() {
    if (!canLoadModels) return;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const query: ProviderModelsQuery = { base_url: baseUrl.trim() };
      if (apiKey.trim()) query.api_key = apiKey.trim();
      if (editing) query.provider_id = editing.id;
      const res = await callApi((t) => listProviderModels(t, query));
      setModelList(res.models);
      setModelQuery("");
      if (res.models.length === 0) {
        setModelsError("This provider returned no models. Type the model name instead.");
      }
    } catch (err) {
      setModelList(null);
      setModelsError(friendlyError(err));
    } finally {
      setModelsLoading(false);
    }
  }

  function pickModel(m: ProviderModelInfo) {
    setModel(m.id);
    if (m.input_price_per_million && m.output_price_per_million) {
      setInputPrice(m.input_price_per_million);
      setOutputPrice(m.output_price_per_million);
      setPricesFromProvider(true);
    } else {
      setPricesFromProvider(false);
    }
  }

  async function saveProviderRecord(): Promise<LLMProvider> {
    const payload = {
      name: name.trim(),
      base_url: baseUrl.trim(),
      model: model.trim(),
      input_price_per_million: inputPrice.trim() || null,
      output_price_per_million: outputPrice.trim() || null,
      is_default: isDefault,
      ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
    };
    if (editing) {
      return callApi((t) => updateProvider(t, editing.id, payload));
    }
    return callApi((t) => createProvider(t, payload));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFormError(null);
    try {
      await saveProviderRecord();
      setDrawerOpen(false);
      await onRefresh();
    } catch (err) {
      setFormError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDrawerTest() {
    setDrawerTesting(true);
    setFormError(null);
    setDrawerTestResult(null);

    try {
      const canTestExistingDirectly =
        editing !== null &&
        !apiKey.trim() &&
        baseUrl.trim() === editing.base_url &&
        model.trim() === editing.model;

      if (canTestExistingDirectly && editing) {
        const started = performance.now();
        const res = await callApi((t) => testProvider(t, editing.id));
        const latencyMs = Math.round(performance.now() - started);
        const nextMeta: Record<number, StoredTestMeta> = {
          ...testMetaById,
          [editing.id]: {
            ok: true,
            at: new Date().toISOString(),
            latencyMs,
            text: `${res.model}: "${res.reply}"`,
          },
        };
        setTestMetaById(nextMeta);
        saveTestMeta(nextMeta);
        setDrawerTestResult({
          ok: true,
          text: `OK, ${(latencyMs / 1000).toFixed(1)}s — "${res.reply}"`,
        });
        return;
      }

      if (!apiKey.trim()) {
        setDrawerTestResult({
          ok: false,
          text: "Enter the API key to test modified endpoint or model settings without saving.",
        });
        return;
      }

      const probe = await callApi((t) =>
        createProvider(t, {
          name: `${name.trim() || "Test"} (probe)`,
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim(),
          input_price_per_million: inputPrice.trim() || null,
          output_price_per_million: outputPrice.trim() || null,
          is_default: false,
        }),
      );

      try {
        const started = performance.now();
        const res = await callApi((t) => testProvider(t, probe.id));
        const latencyMs = Math.round(performance.now() - started);
        setDrawerTestResult({
          ok: true,
          text: `Connection OK (${(latencyMs / 1000).toFixed(1)}s): "${res.reply}" — click ${editing ? "Save changes" : "Create provider"} to persist.`,
        });
      } finally {
        await callApi((t) => deleteProvider(t, probe.id)).catch(() => undefined);
      }
    } catch (err) {
      setDrawerTestResult({
        ok: false,
        text: friendlyError(err),
      });
    } finally {
      setDrawerTesting(false);
    }
  }

  async function handleSetDefault(provider: LLMProvider) {
    setError(null);
    try {
      await callApi((t) =>
        updateProvider(t, provider.id, { is_default: true }),
      );
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    }
  }

  async function handleTest(provider: LLMProvider) {
    setTestingId(provider.id);
    setError(null);
    const started = performance.now();
    try {
      const res = await callApi((t) => testProvider(t, provider.id));
      const latencyMs = Math.round(performance.now() - started);
      const nextMeta: Record<number, StoredTestMeta> = {
        ...testMetaById,
        [provider.id]: {
          ok: true,
          at: new Date().toISOString(),
          latencyMs,
          text: `${res.model}: "${res.reply}"`,
        },
      };
      setTestMetaById(nextMeta);
      saveTestMeta(nextMeta);
    } catch (err) {
      const latencyMs = Math.round(performance.now() - started);
      const nextMeta: Record<number, StoredTestMeta> = {
        ...testMetaById,
        [provider.id]: {
          ok: false,
          at: new Date().toISOString(),
          latencyMs,
          text: friendlyError(err),
        },
      };
      setTestMetaById(nextMeta);
      saveTestMeta(nextMeta);
    } finally {
      setTestingId(null);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await callApi((t) => deleteProvider(t, deleteTarget.id));
      setDeleteTarget(null);
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setDeleting(false);
    }
  }

  async function handleFixGroqPrice(provider: LLMProvider) {
    setFixingPriceId(provider.id);
    setError(null);
    try {
      await callApi((t) =>
        updateProvider(t, provider.id, {
          input_price_per_million: "0.15",
          output_price_per_million: "0.60",
        }),
      );
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setFixingPriceId(null);
    }
  }

  function handleCopyEndpoint(provider: LLMProvider) {
    navigator.clipboard?.writeText(provider.base_url).then(() => {
      setCopiedId(provider.id);
      window.setTimeout(() => setCopiedId(null), 1600);
    });
  }

  function renderProviderCard(p: LLMProvider, className = "") {
    const testMeta = testMetaById[p.id];
    const usageRow = usage?.by_provider.find((row) => row.provider_id === p.id);
    const calls = usageRow?.calls ?? 0;
    const tokens =
      (usageRow?.input_tokens ?? 0) + (usageRow?.output_tokens ?? 0);
    const costTotal = Number(usageRow?.cost_usd ?? 0);

    const hasGroqOssMismatch =
      p.base_url.includes("groq.com") &&
      p.model === "openai/gpt-oss-120b" &&
      (p.input_price_per_million !== "0.15" ||
        p.output_price_per_million !== "0.60");

    return (
      <article
        key={p.id}
        className={`p-5 sm:p-6 flex flex-col justify-between gap-4 ${
          p.is_default ? "bento-card-dark" : "bento-card-sm"
        } ${className}`}
      >
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                className={`text-[19px] font-bold m-0 ${
                  p.is_default ? "text-white" : "text-[#141619]"
                }`}
              >
                {p.name}
              </h2>
              <p
                className={`mono text-[12px] mt-1 mb-0 break-all ${
                  p.is_default
                    ? "text-[#5BE37D]"
                    : "text-[#15803D] dark:text-[#5BE37D]"
                }`}
              >
                {p.model}
              </p>
            </div>
            {p.is_default ? (
              <span className="px-2.5 py-1 rounded-full bg-[#5BE37D] text-[#0A2E16] text-[11px] font-bold shrink-0">
                Default
              </span>
            ) : (
              <button
                type="button"
                onClick={() => handleSetDefault(p)}
                className="btn-pill min-h-[30px] px-3 py-1 text-[11.5px] shrink-0"
              >
                Set as Default
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5 mt-4">
            <div
              className={`rounded-xl px-3 py-2.5 ${
                p.is_default
                  ? "bg-white/6 border border-white/8"
                  : "bg-[#F7F8FA] border border-black/5"
              }`}
            >
              <p
                className={`text-[11px] font-medium m-0 ${
                  p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"
                }`}
              >
                Calls
              </p>
              <p
                className={`text-[18px] font-bold tabular-nums mt-0.5 mb-0 ${
                  p.is_default ? "text-white" : "text-[#141619]"
                }`}
              >
                {calls}
              </p>
            </div>
            <div
              className={`rounded-xl px-3 py-2.5 ${
                p.is_default
                  ? "bg-white/6 border border-white/8"
                  : "bg-[#F7F8FA] border border-black/5"
              }`}
            >
              <p
                className={`text-[11px] font-medium m-0 ${
                  p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"
                }`}
              >
                Tokens
              </p>
              <p
                className={`text-[18px] font-bold tabular-nums mt-0.5 mb-0 ${
                  p.is_default ? "text-white" : "text-[#141619]"
                }`}
              >
                {formatCompactNumber(tokens)}
              </p>
            </div>
            <div
              className={`rounded-xl px-3 py-2.5 ${
                p.is_default
                  ? "bg-white/6 border border-white/8"
                  : "bg-[#F7F8FA] border border-black/5"
              }`}
            >
              <p
                className={`text-[11px] font-medium m-0 ${
                  p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"
                }`}
              >
                Total spend
              </p>
              <p
                className={`text-[18px] font-bold tabular-nums mt-0.5 mb-0 ${
                  p.is_default ? "text-white" : "text-[#141619]"
                }`}
              >
                ${costTotal.toFixed(4)}
              </p>
            </div>
          </div>

          <div
            className={`mt-3 rounded-xl p-3.5 text-[12px] flex flex-col gap-3 ${
              p.is_default ? "bg-white/6" : "bg-[#F7F8FA]"
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span
                  className={`block text-[11px] font-medium ${
                    p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"
                  }`}
                >
                  Endpoint
                </span>
                <span className="mono text-[12.5px] break-all leading-snug mt-0.5 block">
                  {p.base_url}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleCopyEndpoint(p)}
                title="Copy endpoint URL"
                aria-label={`Copy ${p.name} endpoint URL`}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold border-0 cursor-pointer shrink-0 ${
                  p.is_default
                    ? "bg-white/12 text-white hover:bg-white/20"
                    : "bg-[#E5E7EB] text-[#141619] hover:bg-[#D1D5DB]"
                }`}
              >
                <CopyIcon size={11} />
                <span>{copiedId === p.id ? "Copied" : "Copy"}</span>
              </button>
            </div>

            <div
              className={`grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2.5 border-t ${
                p.is_default ? "border-white/10" : "border-black/6"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"}
                >
                  API Key
                </span>
                <span className="mono">••••{p.api_key_last4 || "****"}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span
                  className={p.is_default ? "text-[#9CA3AF]" : "text-[#6B7280]"}
                >
                  Pricing / 1M
                </span>
                <span className="tabular-nums font-medium">
                  ${p.input_price_per_million ?? "0"} in · $
                  {p.output_price_per_million ?? "0"} out
                </span>
              </div>
            </div>

            <div
              className={`pt-2.5 border-t flex items-center justify-between gap-3 flex-wrap ${
                p.is_default ? "border-white/10" : "border-black/6"
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    testMeta
                      ? testMeta.ok
                        ? "bg-[#5BE37D]"
                        : "bg-[#EF4444]"
                      : "bg-[#F59E0B]"
                  }`}
                />
                {testMeta ? (
                  <span
                    title={formatTestStamp(testMeta.at)}
                    className={`text-[12px] font-medium tabular-nums ${
                      testMeta.ok
                        ? p.is_default
                          ? "text-[#5BE37D]"
                          : "text-[#15803D] dark:text-[#5BE37D]"
                        : p.is_default
                          ? "text-[#FCA5A5]"
                          : "text-[#991B1B] dark:text-[#FCA5A5]"
                    }`}
                  >
                    Last tested {timeAgo(testMeta.at).toLowerCase()} —{" "}
                    {testMeta.ok
                      ? `OK, ${(testMeta.latencyMs / 1000).toFixed(1)}s`
                      : "Failed"}
                  </span>
                ) : (
                  <span
                    className={`text-[12px] font-medium ${
                      p.is_default
                        ? "text-[#FCD34D]"
                        : "text-[#92400E] dark:text-[#FCD34D]"
                    }`}
                  >
                    Connection not tested yet
                  </span>
                )}
              </div>

              <button
                type="button"
                disabled={testingId === p.id}
                onClick={() => handleTest(p)}
                className={
                  p.is_default
                    ? "px-3 py-1 rounded-full bg-white text-[#141619] text-[11.5px] font-semibold border-0 cursor-pointer inline-flex items-center gap-1.5 shrink-0"
                    : "btn-pill min-h-[28px] px-3 py-0.5 text-[11.5px] shrink-0"
                }
              >
                <SparkIcon size={12} />
                <span>
                  {testingId === p.id
                    ? "Testing…"
                    : testMeta
                      ? "Re-test"
                      : "Test"}
                </span>
              </button>
            </div>
          </div>

          {hasGroqOssMismatch && (
            <div
              className={`mt-3 rounded-xl border px-3.5 py-2.5 text-[12px] flex items-center justify-between gap-3 flex-wrap ${
                p.is_default
                  ? "bg-[#F59E0B]/15 border-[#F59E0B]/30 text-[#FDE68A]"
                  : "bg-[#FEF3C7] border-[#F59E0B]/30 text-[#92400E]"
              }`}
            >
              <span className="leading-snug">
                Groq published rate for <span className="mono">gpt-oss-120b</span>:{" "}
                <strong className="whitespace-nowrap">$0.15 in / $0.60 out</strong>
              </span>
              <button
                type="button"
                disabled={fixingPriceId === p.id}
                onClick={() => handleFixGroqPrice(p)}
                className="px-3 py-1 rounded-full bg-[#FDE68A] text-[#141619] text-[11.5px] font-bold border-0 cursor-pointer shrink-0"
              >
                {fixingPriceId === p.id ? "Updating…" : "Fix rate"}
              </button>
            </div>
          )}

          {testMeta && !testMeta.ok && (
            <div className="mt-3 rounded-xl bg-[#FEE2E2] text-[#991B1B] px-3 py-2 text-[12px]">
              {testMeta.text}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => openEdit(p)}
            className={
              p.is_default
                ? "px-3.5 py-2 rounded-full bg-white/12 text-white text-[12.5px] font-medium border-0 cursor-pointer"
                : "btn-pill min-h-[36px] px-3.5 py-1 text-[12.5px]"
            }
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => setDeleteTarget(p)}
            aria-label={`Delete ${p.name}`}
            className={
              p.is_default
                ? "w-9 h-9 rounded-full bg-white/10 text-[#FCA5A5] hover:bg-[#EF4444]/25 border-0 flex items-center justify-center cursor-pointer"
                : "w-9 h-9 rounded-full bg-[#FEE2E2] text-[#991B1B] hover:bg-[#FECACA] border-0 flex items-center justify-center cursor-pointer"
            }
          >
            <TrashIcon size={14} />
          </button>
        </div>
      </article>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            AI Providers
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            OpenAI-compatible models encrypted at rest with Fernet. New jobs use your default provider.
          </p>
        </div>

        <button
          type="button"
          onClick={() => openPreset(PRESETS[0])}
          className="btn-obsidian"
        >
          <PlusIcon size={15} />
          <span>Add provider</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      )}

      {limits?.platform_llm_enabled && (
        <div className="bento-card p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <p className="text-[15px] font-semibold text-[#141619] m-0">
                {limits.platform_llm_name || "AutoPR Shared Test API"}
              </p>
              <span className="badge-success">Free trial</span>
            </div>
            <p className="text-[13px] text-[#6B7280] mt-1 mb-0">
              <span className="tabular-nums font-medium text-[#141619]">
                {limits.platform_llm_jobs_remaining ?? 0} of{" "}
                {limits.platform_llm_max_jobs ?? 5}
              </span>{" "}
              trial jobs left on our key, using{" "}
              {platformModelIds(limits).length > 1 ? (
                <>
                  your choice of{" "}
                  <span className="mono text-[#141619]">
                    {platformModelIds(limits).join(", ")}
                  </span>
                </>
              ) : (
                <span className="mono text-[#141619]">
                  {limits.platform_llm_model}
                </span>
              )}
              . Every plan gets the same trial, and it does not reset.
            </p>
            <p className="text-[13px] text-[#6B7280] mt-1 mb-0">
              With your own key, your {planName(limits)} plan allows{" "}
              <span className="font-medium text-[#141619]">{ownKeyAllowance(limits)}</span>.
            </p>
          </div>
          <span className="badge-neutral tabular-nums">
            {limits.platform_llm_jobs_used ?? 0} /{" "}
            {limits.platform_llm_max_jobs ?? 5} used
          </span>
        </div>
      )}

      {loading && providers.length === 0 ? (
        <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
          Loading AI providers…
        </div>
      ) : providers.length === 0 ? (
        <div className="bento-card p-10 text-center">
          <p className="text-[16px] font-semibold text-[#141619] m-0">
            No AI providers configured
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-5 max-w-md mx-auto">
            Choose a preset below to add an OpenAI-compatible key so AutoPR can generate and test pull requests.
          </p>
        </div>
      ) : providers.length === 1 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {renderProviderCard(providers[0], "lg:col-span-8")}
          <aside className="lg:col-span-4 bento-card p-5 sm:p-6 flex flex-col justify-between gap-4">
            <div>
              <p className="text-[12.5px] font-medium text-[#6B7280] m-0">
                30-day usage summary
              </p>
              <p className="text-[36px] font-semibold tracking-tight tabular-nums text-[#141619] mt-2 mb-0 leading-none">
                ${Number(usage?.total_cost_usd ?? 0).toFixed(4)}
              </p>
              <p className="text-[12.5px] text-[#6B7280] mt-2 mb-0">
                Workspace LLM spend across your active provider
              </p>
            </div>

            <div className="flex flex-col divide-y divide-black/6 text-[13px]">
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Total calls</span>
                <span className="font-semibold tabular-nums text-[#141619]">
                  {usage?.call_count ?? 0}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Total tokens</span>
                <span className="font-semibold tabular-nums text-[#141619]">
                  {formatCompactNumber(
                    (usage?.total_input_tokens ?? 0) +
                      (usage?.total_output_tokens ?? 0),
                  )}
                </span>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#6B7280]">Providers configured</span>
                <span className="font-semibold tabular-nums text-[#141619]">
                  1 active
                </span>
              </div>
            </div>

            <Link to="/usage" className="btn-pill w-full no-underline">
              View full usage breakdown →
            </Link>
          </aside>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch">
          {providers.map((p) => renderProviderCard(p))}
        </div>
      )}

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-[18px] font-semibold text-[#141619] m-0">
            Add a provider
          </h2>
          <p className="text-[13px] text-[#6B7280] mt-0.5 mb-0">
            Select a preset to pre-fill its endpoint, model, and default token pricing.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-stretch">
          {PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => openPreset(preset)}
              className="bento-card-sm h-full p-4 text-left hover:border-[var(--border-strong)] transition-colors cursor-pointer flex flex-col justify-between gap-4"
            >
              <div className="w-full">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold text-[#141619]">
                    {preset.label}
                  </span>
                  <span className="w-6 h-6 rounded-full bg-[#F1F2F4] text-[#141619] flex items-center justify-center shrink-0">
                    <PlusIcon size={12} />
                  </span>
                </div>
                <p className="text-[12px] text-[#6B7280] mt-1.5 mb-0 leading-snug">
                  {preset.tagline}
                </p>
              </div>
              <div className="w-full pt-2.5 border-t border-black/5 flex flex-col gap-1">
                <span className="text-[11px] font-medium text-[#374151] tabular-nums">
                  {preset.input_price && preset.output_price
                    ? `$${preset.input_price} in · $${preset.output_price} out / 1M`
                    : "Custom rate per 1M"}
                </span>
                <span className="mono text-[11px] text-[#6B7280] truncate block">
                  {preset.id === "custom"
                    ? "Custom HTTPS URL"
                    : preset.id === "ollama"
                      ? preset.base_url
                      : preset.base_url.replace("https://", "")}
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>

      <Modal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        labelledBy="delete-provider-title"
        maxWidthClass="max-w-[440px]"
      >
        {deleteTarget && (
          <>
            <h2
              id="delete-provider-title"
              className="text-[19px] font-bold text-[#141619] m-0"
            >
              Delete {deleteTarget.name}?
            </h2>
            <p className="text-[13.5px] text-[#6B7280] mt-2 mb-5 leading-relaxed">
              {deleteTarget.is_default
                ? `Delete ${deleteTarget.name}? It's your Default provider. New jobs will fail until you set another Default.`
                : `Remove ${deleteTarget.name} (${deleteTarget.model}) from AutoPR? Past job cost receipts stay intact.`}
            </p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="btn-pill"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="btn-danger-pill"
              >
                {deleting ? "Deleting…" : `Delete ${deleteTarget.name}`}
              </button>
            </div>
          </>
        )}
      </Modal>

      <Modal
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        labelledBy="provider-drawer-title"
        maxWidthClass="max-w-[560px]"
      >
        <div className="flex flex-col gap-5">
          <div>
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="provider-drawer-title"
                  className="text-[20px] font-bold text-[#141619] m-0"
                >
                  {editing ? `Edit ${editing.name}` : "Add AI provider"}
                </h2>
                <p className="text-[12.5px] text-[#92400E] dark:text-[#FCD34D] font-medium mt-1 mb-0">
                  Only https URLs are allowed (SSRF protection).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close modal"
                className="w-9 h-9 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center cursor-pointer border-0 shrink-0"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <form
              id="provider-drawer-form"
              onSubmit={handleSubmit}
              className="mt-5 flex flex-col gap-3.5"
            >
              {formError && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium"
                >
                  {formError}
                </div>
              )}

              {drawerTestResult && (
                <div
                  role="status"
                  className={`rounded-xl px-4 py-3 text-[13px] font-medium ${
                    drawerTestResult.ok
                      ? "bg-[#DCFCE7] text-[#14532D]"
                      : "bg-[#FEE2E2] text-[#991B1B]"
                  }`}
                >
                  {drawerTestResult.text}
                </div>
              )}

              <div>
                <label className="block text-[12.5px] font-semibold text-[#374151] mb-1">
                  Provider name
                </label>
                <input
                  type="text"
                  className="input-field"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="block text-[12.5px] font-semibold text-[#374151] mb-1">
                  Base URL
                </label>
                <input
                  type="url"
                  className="input-field mono text-[13px]"
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    if (modelList || modelsError) resetModelPicker();
                  }}
                  placeholder="https://api.groq.com/openai/v1"
                  required
                />
                <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                  Only <span className="mono">https://</span> public URLs are accepted unless self-hosted URLs are enabled on the server.
                </p>
              </div>

              <div>
                <label className="block text-[12.5px] font-semibold text-[#374151] mb-1">
                  {editing ? "Replace API key (leave blank to keep)" : "API key"}
                </label>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    className="input-field mono text-[13px] pr-11"
                    placeholder={editing ? "••••••••••••" : "gsk_... or sk-..."}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    required={!editing}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? "Hide API key" : "Show API key"}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#141619] bg-transparent border-0 cursor-pointer p-1"
                  >
                    {showKey ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}
                  </button>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label
                    htmlFor="provider-model"
                    className="block text-[12.5px] font-semibold text-[#374151]"
                  >
                    Model name
                  </label>
                  <button
                    type="button"
                    onClick={handleLoadModels}
                    disabled={!canLoadModels || modelsLoading}
                    title={
                      canLoadModels
                        ? "Fetch the models this API key can use"
                        : "Enter the base URL and API key first"
                    }
                    className="text-[12px] font-semibold text-[#16A34A] dark:text-[#5BE37D] hover:underline bg-transparent border-0 p-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 disabled:no-underline"
                  >
                    {modelsLoading ? "Loading models…" : modelList ? "Reload models" : "Load models"}
                  </button>
                </div>
                <input
                  id="provider-model"
                  type="text"
                  className="input-field mono text-[13px]"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    setPricesFromProvider(false);
                  }}
                  placeholder="openai/gpt-oss-120b"
                  required
                />
                {modelsError ? (
                  <p role="alert" className="text-[12px] font-medium text-[#991B1B] mt-1.5 mb-0">
                    {modelsError}
                  </p>
                ) : (
                  !modelList && (
                    <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                      Load models to pick from your provider&apos;s list, or type a model name.
                    </p>
                  )
                )}
                {modelList && modelList.length > 0 && (
                  <div className="mt-2 rounded-2xl border border-black/8 bg-[#F7F8FA] overflow-hidden m-pop m-pop-left">
                    <div className="p-2 border-b border-black/8">
                      <input
                        type="search"
                        value={modelQuery}
                        onChange={(e) => setModelQuery(e.target.value)}
                        placeholder={`Search ${modelList.length} models`}
                        aria-label="Search models"
                        className="input-field text-[13px] min-h-[36px]"
                      />
                    </div>
                    <ul
                      aria-label="Available models"
                      data-lenis-prevent
                      className="list-none m-0 p-1 max-h-[220px] overflow-y-auto"
                    >
                      {filteredModels.map((m) => {
                        const selected = m.id === model.trim();
                        const meta = modelMeta(m);
                        return (
                          <li key={m.id}>
                            <button
                              type="button"
                              aria-pressed={selected}
                              onClick={() => pickModel(m)}
                              className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left border-0 cursor-pointer transition-colors ${
                                selected
                                  ? "bg-[#141619] text-white"
                                  : "bg-transparent text-[#141619] hover:bg-black/5"
                              }`}
                            >
                              <span className="mono text-[12.5px] truncate">{m.id}</span>
                              {meta && (
                                <span
                                  className={`text-[11px] shrink-0 tabular-nums ${
                                    selected ? "text-white/70" : "text-[#6B7280]"
                                  }`}
                                >
                                  {meta}
                                </span>
                              )}
                            </button>
                          </li>
                        );
                      })}
                      {filteredModels.length === 0 && (
                        <li className="px-3 py-2 text-[12.5px] text-[#6B7280]">
                          No models match. You can still type the name above.
                        </li>
                      )}
                    </ul>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12.5px] font-semibold text-[#374151] mb-1">
                    Input $/1M tokens
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input-field mono tabular-nums"
                    value={inputPrice}
                    onChange={(e) => {
                      setInputPrice(e.target.value);
                      setPricesFromProvider(false);
                    }}
                  />
                </div>
                <div>
                  <label className="block text-[12.5px] font-semibold text-[#374151] mb-1">
                    Output $/1M tokens
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    className="input-field mono tabular-nums"
                    value={outputPrice}
                    onChange={(e) => {
                      setOutputPrice(e.target.value);
                      setPricesFromProvider(false);
                    }}
                  />
                </div>
                {pricesFromProvider && (
                  <p className="col-span-2 text-[11.5px] text-[#16A34A] dark:text-[#5BE37D] -mt-1 mb-0">
                    Prices filled in from the provider&apos;s model list.
                  </p>
                )}
              </div>

              <label className="flex items-center gap-2.5 text-[13.5px] font-medium text-[#141619] pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isDefault}
                  onChange={(e) => setIsDefault(e.target.checked)}
                  className="w-4 h-4 accent-[#141619]"
                />
                Use as default provider for new AutoPR jobs
              </label>
            </form>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-black/8">
            <button
              type="button"
              disabled={drawerTesting || saving}
              onClick={handleDrawerTest}
              className="btn-pill"
            >
              <SparkIcon size={14} />
              <span>{drawerTesting ? "Testing…" : "Test connection"}</span>
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="btn-pill"
              >
                Cancel
              </button>
              <button
                type="submit"
                form="provider-drawer-form"
                disabled={saving || drawerTesting}
                className="btn-obsidian"
              >
                {saving ? "Saving…" : editing ? "Save changes" : "Create provider"}
              </button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
