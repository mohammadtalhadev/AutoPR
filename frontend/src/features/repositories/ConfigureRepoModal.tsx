import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { detectRepoConfig, friendlyError, updateRepo } from "@/api";
import type { Repository } from "@/api";
import type { LanguagePreset } from "@/features/repositories/languagePresets";
import { CloseIcon, SparkIcon } from "@/components/ui/Icons";
import LanguagePresetField from "@/features/repositories/LanguagePresetField";
import Modal from "@/components/ui/Modal";

interface ConfigureRepoModalProps {
  repo: Repository | null;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onClose: () => void;
  onSaved: (updated: Repository) => void;
  onViewRepoDetail: (repoId: number) => void;
  /** Start with "enabled" on, e.g. after an enable that needs manual setup. */
  enableOnSave?: boolean;
  /** Replaces the default note at the top of the form. */
  note?: string;
}

export default function ConfigureRepoModal({
  repo,
  callApi,
  onClose,
  onSaved,
  onViewRepoDetail,
  enableOnSave = false,
  note,
}: ConfigureRepoModalProps) {
  const [enabled, setEnabled] = useState(false);
  const [language, setLanguage] = useState("");
  const [setupCommand, setSetupCommand] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [dockerImage, setDockerImage] = useState("");
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  useEffect(() => {
    if (!repo) return;
    setEnabled(enableOnSave || repo.enabled);
    setLanguage("");
    setSetupCommand(repo.setup_command);
    setTestCommand(repo.test_command);
    setDockerImage(repo.docker_image);
    setError(null);
    setStatusNote(
      note ??
        (!repo.test_command.trim() && !repo.setup_command.trim()
          ? "Configure or auto-detect a test command before enabling this repository."
          : null),
    );
  }, [repo, enableOnSave, note]);

  async function handleAutoDetect() {
    if (!repo) return;
    setDetecting(true);
    setError(null);
    try {
      const detected = await callApi((t) => detectRepoConfig(t, repo.id));
      if (!detected.detected) {
        setStatusNote(
          "No supported project or test files (Python, Node.js, Go, Rust, or PHP) were found. Enter commands manually.",
        );
        return;
      }
      setSetupCommand(detected.setup_command);
      setTestCommand(detected.test_command);
      setDockerImage(detected.docker_image);
      setStatusNote(
        `Detected ${detected.detected} from ${detected.file}. Review and click Save changes.`,
      );
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setDetecting(false);
    }
  }

  function handleLanguageSelect(
    value: string,
    preset: LanguagePreset | undefined,
  ) {
    setLanguage(value);
    if (!preset) return;
    setSetupCommand(preset.setupCommand);
    setTestCommand(preset.testCommand);
    setDockerImage(preset.dockerImage);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!repo) return;
    if (enabled && !testCommand.trim() && !setupCommand.trim()) {
      setError("Set a test command (or click Auto-detect) before enabling this repository.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const updated = await callApi((t) =>
        updateRepo(t, repo.id, {
          enabled,
          setup_command: setupCommand,
          test_command: testCommand,
          docker_image: dockerImage,
        }),
      );
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={repo !== null}
      onClose={onClose}
      labelledBy="configure-repo-title"
      maxWidthClass="max-w-[580px]"
    >
      {repo && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2
                id="configure-repo-title"
                className="text-[20px] font-bold tracking-tight text-[#141619] truncate m-0"
              >
                Configure {repo.name}
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-1 mb-0 truncate">
                {repo.full_name} · branch <span className="mono">{repo.default_branch}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close configuration dialog"
              className="w-9 h-9 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center border-0 cursor-pointer shrink-0"
            >
              <CloseIcon size={16} />
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <button
              type="button"
              onClick={handleAutoDetect}
              disabled={detecting || saving}
              className="btn-pill min-h-[34px] px-3 py-1 text-[12.5px]"
            >
              <SparkIcon size={14} />
              <span>{detecting ? "Detecting…" : "Auto-detect stack"}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const targetId = repo.id;
                onClose();
                onViewRepoDetail(targetId);
              }}
              className="text-[12.5px] font-semibold text-[#374151] hover:text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
            >
              View open issues &amp; details →
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium"
            >
              {error}
            </div>
          )}

          {statusNote && !error && (
            <div
              role="status"
              className="rounded-xl bg-[#FEF3C7] text-[#92400E] px-4 py-2.5 text-[12.5px] font-medium"
            >
              {statusNote}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#F7F8FA] border border-black/6 p-3.5">
            <div>
              <p className="text-[13.5px] font-semibold text-[#141619] m-0">
                Enable repository
              </p>
              <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0">
                Installs the <span className="mono">@autopr</span> webhook and allows queuing jobs.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((v) => !v)}
              className="toggle-track border-0 p-0"
              data-checked={enabled}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <LanguagePresetField
            value={language}
            onSelect={handleLanguageSelect}
            disabled={saving || detecting}
          />

          <div>
            <label
              htmlFor="modal-setup-cmd"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1"
            >
              Setup command
            </label>
            <input
              id="modal-setup-cmd"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="pip install -r requirements.txt"
              value={setupCommand}
              onChange={(e) => setSetupCommand(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="modal-test-cmd"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1"
            >
              Test command
            </label>
            <input
              id="modal-test-cmd"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="pytest -q or npm test"
              value={testCommand}
              onChange={(e) => setTestCommand(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="modal-docker-img"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1"
            >
              Docker sandbox image
            </label>
            <input
              id="modal-docker-img"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="python:3.12-slim"
              value={dockerImage}
              onChange={(e) => setDockerImage(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button type="button" onClick={onClose} className="btn-pill">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || detecting}
              className="btn-obsidian"
            >
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
