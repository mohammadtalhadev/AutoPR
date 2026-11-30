import { LANGUAGE_PRESETS } from "../languagePresets";
import type { LanguagePreset } from "../languagePresets";
import Dropdown from "./Dropdown";
import type { DropdownOption } from "./Dropdown";

const PRESET_OPTIONS: DropdownOption[] = [
  { value: "", label: "Pick a language to fill the commands below…" },
  ...LANGUAGE_PRESETS.map((p) => ({
    value: p.id,
    label: p.label,
    meta: p.dockerImage,
  })),
];

interface LanguagePresetFieldProps {
  value: string;
  onSelect: (presetId: string, preset: LanguagePreset | undefined) => void;
  disabled?: boolean;
}

export default function LanguagePresetField({
  value,
  onSelect,
  disabled = false,
}: LanguagePresetFieldProps) {
  function handleChange(presetId: string) {
    const preset = LANGUAGE_PRESETS.find((p) => p.id === presetId);
    onSelect(presetId, preset);
  }

  return (
    <div>
      <span className="block text-[12.5px] font-semibold text-[#374151] mb-1.5">
        Language preset
      </span>
      <Dropdown
        value={value}
        options={PRESET_OPTIONS}
        onChange={handleChange}
        placeholder="Pick a language to fill the commands below…"
        ariaLabel="Language preset"
        disabled={disabled}
      />
      <p className="text-[12px] text-[#6B7280] mt-1.5 mb-0">
        Fills the setup command, test command and Docker image below. You can
        still edit them after.
      </p>
    </div>
  );
}
