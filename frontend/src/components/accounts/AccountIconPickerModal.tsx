import React, { useId, useState } from "react";
import { Check } from "lucide-react";
import type { AccountType } from "../../types";
import { getAccountTypeMeta } from "../../constants/canadianAccountTypes";
import {
  ICON_PALETTE,
  COLOR_SWATCHES,
  type IconOption,
  type ColorSwatch,
} from "../../constants/iconPalette";
import { AccountIcon } from "../common/AccountIcon";
import { Money } from "../common/Money";
import { Dialog } from "../common/Dialog";
import { errorMessage } from "../../services/api";
import { chipTab, labelText, primaryButton, scrollList, secondaryButton } from "../common/ui";

interface AccountIconPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
  accountType: AccountType;
  accountName: string;
  institution?: string;
  balance?: number;
  currentIcon?: string | null;
  currentColor?: string | null;
  /** May reject: the picker stays open and says why. */
  onSave: (icon: string, color: string) => void | Promise<void>;
}

const sectionLabel = `block ${labelText}`;
const linkButton =
  "min-h-11 md:min-h-0 text-sm text-accent-subtle text-right hover:underline underline-offset-4 cursor-pointer";

export const AccountIconPickerModal: React.FC<AccountIconPickerModalProps> = ({
  isOpen,
  onClose,
  accountType,
  accountName,
  institution,
  balance = 0,
  currentIcon,
  currentColor,
  onSave,
}) => {
  const meta = getAccountTypeMeta(accountType);

  const [selectedIcon, setSelectedIcon] = useState<string>(
    currentIcon || meta.defaultIcon || "wallet"
  );
  const [selectedColor, setSelectedColor] = useState<string>(
    currentColor || meta.defaultColor || "#10B981"
  );
  const [activeCategory, setActiveCategory] = useState<
    "all" | "banking" | "registered" | "growth" | "debt" | "assets"
  >("all");

  const previewId = useId();
  const colourId = useId();
  const iconId = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!isOpen) return null;

  const categories = [
    { id: "all", label: "All icons" },
    { id: "registered", label: "Registered (CRA)" },
    { id: "banking", label: "Banking" },
    { id: "growth", label: "Investments" },
    { id: "debt", label: "Loans and debt" },
    { id: "assets", label: "Assets" },
  ] as const;

  const filteredIcons =
    activeCategory === "all"
      ? ICON_PALETTE
      : ICON_PALETTE.filter((i) => i.category === activeCategory);

  const handleApply = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(selectedIcon, selectedColor);
      onClose();
    } catch (err) {
      setError(`Couldn't save the icon. ${errorMessage(err)}`);
      setSaving(false);
    }
  };

  return (
    <Dialog
      onClose={onClose}
      size="lg"
      title="Account icon and colour"
      description="Pick an icon and a colour to tell this account apart"
      footer={
        <>
          {error && (
            <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
              {error}
            </p>
          )}
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button
            type="button"
            onClick={handleApply}
            disabled={saving}
            aria-busy={saving}
            className={`${primaryButton} disabled:opacity-50 disabled:cursor-default`}
          >
            {saving ? "Saving…" : "Apply"}
          </button>
        </>
      }
    >
      <div className="space-y-8 text-base">
          {/* Live Card Preview */}
          <div>
            <div id={previewId} className={`${sectionLabel} mb-2`}>Preview</div>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div role="group" aria-labelledby={previewId} className="flex items-center gap-3 min-w-0">
                <AccountIcon
                  type={accountType}
                  icon={selectedIcon}
                  color={selectedColor}
                  size="xl"
                />
                <div className="min-w-0">
                  <div className="text-base font-medium text-main break-words">
                    {accountName || meta.name}
                  </div>
                  <div className="text-sm text-sub mt-0.5 break-words">
                    {institution || "Institution"} · {meta.shortName}
                  </div>
                </div>
              </div>

              <div className="text-right shrink-0">
                <Money value={balance} className="block text-lg font-medium text-main" />
                <div className="text-sm text-sub mt-1">Current balance</div>
              </div>
            </div>
          </div>

          {/* Color Palette Swatches */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-x-4 mb-2">
              <div id={colourId} className={sectionLabel}>Colour</div>
              <button
                type="button"
                onClick={() => setSelectedColor(meta.defaultColor)}
                className={linkButton}
              >
                Reset to default ({meta.shortName})
              </button>
            </div>

            <div role="group" aria-labelledby={colourId} className="grid grid-cols-6 sm:grid-cols-12 gap-2">
              {COLOR_SWATCHES.map((swatch: ColorSwatch) => {
                const isSelected =
                  selectedColor.toLowerCase() === swatch.hex.toLowerCase();
                return (
                  <button
                    key={swatch.id}
                    type="button"
                    title={swatch.name}
                    aria-label={swatch.name}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedColor(swatch.hex)}
                    className={`h-11 md:h-8 rounded-lg flex items-center justify-center cursor-pointer ${
                      isSelected
                        ? "ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]"
                        : ""
                    }`}
                    style={{ backgroundColor: swatch.hex }}
                  >
                    {isSelected && <Check className="w-4 h-4 text-white" strokeWidth={2} />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Icon Category Tabs & Glyphs Grid */}
          <div>
            <div className="flex flex-wrap items-center justify-between gap-x-4 mb-2">
              <div id={iconId} className={sectionLabel}>Icon</div>
              <button
                type="button"
                onClick={() => setSelectedIcon(meta.defaultIcon)}
                className={linkButton}
              >
                Reset to default icon
              </button>
            </div>

            {/* Category Tabs */}
            <div role="group" aria-label="Icon category" className="flex flex-wrap gap-x-1 mb-3">
              {categories.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setActiveCategory(c.id)}
                  aria-pressed={activeCategory === c.id}
                  className={chipTab(activeCategory === c.id)}
                >
                  {c.label}
                </button>
              ))}
            </div>

            {/* Icons Grid */}
            <div role="group" aria-labelledby={iconId} className={`grid grid-cols-4 sm:grid-cols-6 gap-2 md:max-h-64 md:overflow-y-auto p-1 ${scrollList}`}>
              {filteredIcons.map((opt: IconOption) => {
                const isSelected = selectedIcon === opt.id;
                const IconComponent = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    title={opt.name}
                    aria-label={opt.name}
                    aria-pressed={isSelected}
                    onClick={() => setSelectedIcon(opt.id)}
                    className={`min-h-16 min-w-0 flex flex-col items-center justify-center gap-1.5 px-1 py-2 rounded-lg transition-colors cursor-pointer ${
                      isSelected ? "bg-accent-subtle text-accent-subtle" : "bg-surface-hover text-sub"
                    }`}
                  >
                    <IconComponent
                      className="w-7 h-7 shrink-0"
                      style={{ color: isSelected ? selectedColor : undefined, strokeWidth: 1.5 }}
                    />
                    <span className="text-[11px] leading-tight break-words w-full text-center">
                      {opt.name.split(" ")[0]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
    </Dialog>
  );
};
