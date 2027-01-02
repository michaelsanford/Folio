import React, { useEffect, useRef } from "react";
import { Sun, Moon, Monitor, Check } from "lucide-react";
import { NumberFormatSettings } from "./NumberFormatSettings";
import { NavOrderSettings } from "./NavOrderSettings";
import { useTheme, THEMES, TYPE_STYLES, type ThemeId, type ColorMode, type ThemeDefinition } from "../../context/ThemeContext";
import { primaryButton } from "./ui";
import { Dialog } from "./Dialog";

interface ThemePickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Scroll to this section when opened. */
  initialSection?: "navigation";
}

export const ThemePickerModal: React.FC<ThemePickerModalProps> = ({ isOpen, onClose, initialSection }) => {
  const { theme, mode, resolvedMode, setTheme, setMode, typeStyle, setTypeStyle } = useTheme();
  const navSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen && initialSection === "navigation") {
      navSectionRef.current?.scrollIntoView?.({ block: "start" });
    }
  }, [isOpen, initialSection]);

  if (!isOpen) return null;

  const renderThemeCard = (t: ThemeDefinition) => {
    const isSelected = theme === t.id;
    return (
      <button
        key={t.id}
        type="button"
        onClick={() => setTheme(t.id as ThemeId)}
        aria-pressed={isSelected}
        className={`relative min-w-0 text-left p-3.5 rounded-lg transition-colors cursor-pointer ${
          isSelected ? "bg-accent-subtle" : "bg-surface-hover"
        }`}
      >
        <div className="mb-2.5">
          <span className={`text-base font-semibold break-words ${isSelected ? "text-accent-subtle" : "text-main"}`}>{t.name}</span>
        </div>

        {/* Colour swatches scoped to this theme's own tokens; check keeps a fixed slot */}
        <div className="flex items-center justify-between gap-2">
          <div data-theme={t.id} data-mode={resolvedMode} className="flex items-center gap-1.5" aria-hidden="true">
            <div
              className="w-4 h-4 rounded-full border border-subtle bg-canvas forced-color-adjust-none"
              title="Canvas background"
            />
            <div
              className="w-4 h-4 rounded-full bg-accent-main forced-color-adjust-none"
              title="Primary accent"
            />
            <div
              className="w-4 h-4 rounded-full bg-positive forced-color-adjust-none"
              title="Positive (assets, inflow)"
            />
            <div
              className="w-4 h-4 rounded-full bg-negative forced-color-adjust-none"
              title="Negative (debt, outflow)"
            />
          </div>
          <Check
            className={`w-4 h-4 shrink-0 ${isSelected ? "text-accent-subtle" : "invisible"}`}
            strokeWidth={2}
            aria-hidden="true"
          />
        </div>
      </button>
    );
  };

  return (
    <Dialog
      title="Appearance"
      description="Saved to your profile across devices"
      onClose={onClose}
      size="lg"
      initialFocusRef={initialSection === "navigation" ? navSectionRef : undefined}
      footer={
        <>
          <div className="text-sm text-sub min-w-0 break-words mr-auto">
            Active: <span className="text-main">{THEMES.find((t) => t.id === theme)?.name}</span> ({resolvedMode})
          </div>
          <button type="button" onClick={onClose} className={primaryButton}>
            Done
          </button>
        </>
      }
    >
        <div className="space-y-10">
          {/* Mode selector */}
          <div>
            <h3 id="theme-mode-label" className="text-base font-semibold text-main mb-3">Colour mode</h3>
            <div role="group" aria-labelledby="theme-mode-label" className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "light" as ColorMode, label: "Light", icon: Sun },
                  { id: "dark" as ColorMode, label: "Dark", icon: Moon },
                  { id: "system" as ColorMode, label: "System", icon: Monitor },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const isSelected = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    aria-pressed={isSelected}
                    data-autofocus={isSelected && initialSection !== "navigation" ? "" : undefined}
                    className={`min-h-11 md:min-h-10 flex flex-wrap items-center justify-center gap-x-2 px-3 py-1 rounded-lg text-base md:text-sm transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-accent-subtle text-accent-subtle font-semibold"
                        : "bg-surface-subtle text-sub hover:text-main"
                    }`}
                  >
                    <Icon
                      aria-hidden="true"
                      className={`w-4 h-4 ${isSelected ? "text-accent-subtle" : "text-sub"}`}
                      strokeWidth={1.5}
                    />
                    <span>{m.label}</span>
                    {isSelected && m.id === "system" && (
                      <span className="text-sm font-normal">({resolvedMode})</span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Type styles */}
          <div>
            <h3 id="theme-type" className="text-base font-semibold text-main mb-3">Type style</h3>
            <div role="group" aria-labelledby="theme-type" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {TYPE_STYLES.map((t) => {
                const isSelected = typeStyle === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTypeStyle(t.id)}
                    aria-pressed={isSelected}
                    className={`relative min-w-0 text-left p-3.5 rounded-lg transition-colors cursor-pointer ${
                      isSelected ? "bg-accent-subtle" : "bg-surface-hover"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-base font-semibold break-words ${isSelected ? "text-accent-subtle" : "text-main"}`}
                        style={{ fontFamily: t.display }}
                      >
                        {t.name}
                      </span>
                      <Check
                        className={`w-4 h-4 shrink-0 ${isSelected ? "text-accent-subtle" : "invisible"}`}
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Colour themes */}
          <div>
            <h3 id="theme-palettes" className="text-base font-semibold text-main mb-3">Colour themes</h3>
            <div role="group" aria-labelledby="theme-palettes" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {THEMES.map(renderThemeCard)}
            </div>
          </div>

          {/* Number formats */}
          <div>
            <h3 className="text-base font-semibold text-main mb-4">Numbers and currency</h3>
            <NumberFormatSettings />
          </div>

          {/* Navigation order */}
          <div ref={navSectionRef} tabIndex={-1} className="outline-none">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 mb-4">
              <h3 className="text-base font-semibold text-main">Navigation</h3>
              <span className="text-sm text-sub">Top five appear in the mobile bottom bar</span>
            </div>
            <NavOrderSettings />
          </div>
        </div>

    </Dialog>
  );
};
