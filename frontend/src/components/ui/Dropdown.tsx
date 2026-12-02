import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon, ChevronDownIcon } from "@/components/ui/Icons";

export interface DropdownOption<T extends string = string> {
  value: T;
  label: string;
  meta?: string;
}

interface DropdownProps<T extends string = string> {
  value: T;
  options: DropdownOption<T>[];
  onChange: (value: T) => void;
  prefix?: string;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
  align?: "left" | "right";
  disabled?: boolean;
}

export default function Dropdown<T extends string = string>({
  value,
  options,
  onChange,
  prefix,
  placeholder = "Select…",
  ariaLabel,
  className = "",
  align = "left",
  disabled = false,
}: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(() =>
    Math.max(
      0,
      options.findIndex((opt) => opt.value === value),
    ),
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const listboxId = useId();

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    if (!open) return;
    const idx = Math.max(
      0,
      options.findIndex((opt) => opt.value === value),
    );
    setActiveIndex(idx);
  }, [open, value, options]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const activeEl = optionRefs.current[activeIndex];
    if (typeof activeEl?.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex]);

  function handleKeyNavigation(e: React.KeyboardEvent<HTMLElement>, fromTrigger: boolean) {
    if (disabled) return;
    if (e.key === "Tab") {
      if (open) setOpen(false);
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (options.length === 0) return;
      const delta = e.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((prev) => (prev + delta + options.length) % options.length);
      return;
    }
    if (!open || options.length === 0) return;
    if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      const target = options[activeIndex];
      if (target) {
        e.preventDefault();
        onChange(target.value);
        setOpen(false);
        if (!fromTrigger) {
          triggerRef.current?.focus();
        }
      }
    }
  }

  const triggerText = selectedOption
    ? prefix
      ? `${prefix}${selectedOption.label}`
      : selectedOption.label
    : placeholder;

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && options[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined
        }
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={(e) => handleKeyNavigation(e, true)}
        className="w-full h-[44px] px-4 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[13px] font-medium text-[var(--ink-obsidian)] flex items-center justify-between gap-2.5 cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <span className="truncate text-left">{triggerText}</span>
        <ChevronDownIcon
          size={15}
          className={`shrink-0 text-[var(--ink-muted)] transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          tabIndex={-1}
          onKeyDown={(e) => handleKeyNavigation(e, false)}
          className={`m-pop ${align === "right" ? "" : "m-pop-left"} absolute ${align === "right" ? "right-0" : "left-0"} min-w-full w-max max-w-[calc(100vw-2rem)] mt-1.5 rounded-[14px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-[6px] max-h-[280px] overflow-y-auto z-40`}
          style={{ boxShadow: "0 8px 32px rgba(0, 0, 0, 0.12)" }}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isActive = idx === activeIndex;
            return (
              <button
                key={opt.value}
                id={`${listboxId}-opt-${idx}`}
                ref={(el) => {
                  optionRefs.current[idx] = el;
                }}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
                className={`w-full min-h-[40px] px-[12px] py-2 rounded-[8px] flex items-center justify-between gap-2.5 text-left text-[13px] border-0 cursor-pointer transition-colors ${
                  isActive
                    ? "bg-[#F5F5F4] dark:bg-[#252a33] text-[var(--ink-obsidian)]"
                    : "bg-transparent text-[var(--ink-obsidian)] hover:bg-[#F5F5F4] dark:hover:bg-[#252a33]"
                } ${isSelected ? "font-semibold" : "font-normal"}`}
              >
                <span className="truncate flex items-center gap-2 min-w-0">
                  <span className="truncate">{opt.label}</span>
                  {opt.meta && (
                    <span className="text-[11.5px] font-normal text-[var(--ink-muted)] mono shrink-0">
                      {opt.meta}
                    </span>
                  )}
                </span>
                {isSelected && (
                  <CheckIcon
                    size={14}
                    className="shrink-0 text-[var(--ink-obsidian)]"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
