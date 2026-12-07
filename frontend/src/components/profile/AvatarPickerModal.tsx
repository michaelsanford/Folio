import React, { useEffect, useState } from "react";
import { Dices, X } from "lucide-react";
import { Avatar } from "../common/avatar/Avatar";
import { AVATAR_GLYPH_NAMES, AVATAR_GLYPHS, DEFAULT_GLYPH, glyphLabel } from "../common/avatar/glyphs";
import { avatarTints, TINT_NAMES } from "../common/avatar/palette";
import { randomSeed } from "../common/avatar/seed";
import { useAvatarPalette, useMyAvatar } from "../../hooks/useAvatar";
import { setAvatarPref, type AvatarChoice, type AvatarStyle } from "../../utils/avatarPref";
import { chipTab, iconButton, labelText, modalOverlay, primaryButton, secondaryButton } from "../common/ui";

interface AvatarPickerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const FAMILIES: { style: AvatarStyle; label: string; about: string }[] = [
  { style: "glyph", label: "Glyphs", about: "Pick an emblem and a tint." },
  { style: "cards", label: "Cards", about: "The cards from the Folio icon, shuffled from your email." },
  { style: "guilloche", label: "Rosette", about: "The engraved pattern on banknotes, drawn from your email." },
  { style: "candles", label: "Candles", about: "A rising candle chart, drawn from your email." },
];

/** With the email tile, eight: one row on a dialog, two even rows of four on a phone. */
const ROLL_COUNT = 7;
const dealSeeds = () => Array.from({ length: ROLL_COUNT }, randomSeed);

const tileButton = (selected: boolean) =>
  `size-14 md:size-12 shrink-0 inline-flex items-center justify-center rounded-full transition-transform hover:scale-105 cursor-pointer ${
    selected ? "ring-2 ring-[var(--accent-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]" : ""
  }`;

export interface AvatarPickerBodyProps {
  draft: AvatarChoice;
  setDraft: React.Dispatch<React.SetStateAction<AvatarChoice>>;
}

/** Controlled body for choosing a glyph, an email-derived drawing, or a random roll. */
export const AvatarPickerBody: React.FC<AvatarPickerBodyProps> = ({ draft, setDraft }) => {
  const palette = useAvatarPalette();
  const [rolls, setRolls] = useState<string[]>(dealSeeds);

  const family = FAMILIES.find((f) => f.style === draft.style) ?? FAMILIES[0];
  const tints = avatarTints(palette);
  const glyph = draft.glyph && AVATAR_GLYPHS[draft.glyph] ? draft.glyph : DEFAULT_GLYPH;
  const tint = draft.tint ?? 0;

  const chooseFamily = (style: AvatarStyle) =>
    setDraft(style === "glyph" ? { style, glyph, tint } : { style, seed: draft.style === style ? draft.seed : undefined });

  return (
    <div className="flex flex-col gap-6">
      {/* Preview */}
      <div className="flex items-end gap-5 pt-2">
        <Avatar choice={draft} size={96} label="Preview of your avatar" />
        <Avatar choice={draft} size={40} />
        <Avatar choice={draft} size={28} />
        <Avatar choice={draft} size={20} />
      </div>

      {/* Families */}
      <div>
        <div role="tablist" aria-label="Avatar style" className="grid grid-cols-4 sm:flex sm:flex-wrap items-end sm:gap-x-1 border-b border-subtle">
          {FAMILIES.map((f) => (
            <button
              key={f.style}
              type="button"
              role="tab"
              aria-selected={draft.style === f.style}
              onClick={() => chooseFamily(f.style)}
              className={`-mb-px justify-center px-1! sm:px-3! ${chipTab(draft.style === f.style)}`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="mt-3 text-base md:text-sm text-sub">{family.about}</p>
      </div>

      {draft.style === "glyph" ? (
        <>
          <div>
            <span className={`block mb-2 ${labelText}`}>Emblem</span>
            <div className="flex flex-wrap gap-1">
              {AVATAR_GLYPH_NAMES.map((name) => {
                const Icon = AVATAR_GLYPHS[name];
                const selected = glyph === name;
                return (
                  <button
                    key={name}
                    type="button"
                    aria-label={glyphLabel(name)}
                    aria-pressed={selected}
                    title={glyphLabel(name)}
                    onClick={() => setDraft({ style: "glyph", glyph: name, tint })}
                    className={`size-11 inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer ${
                      selected ? "bg-accent-subtle text-accent-subtle" : "text-main bg-surface-hover"
                    }`}
                  >
                    <Icon className="w-6 h-6" strokeWidth={1.75} />
                  </button>
                );
              })}
            </div>
          </div>
          <div>
            <span className={`block mb-2 ${labelText}`}>Tint</span>
            <div className="flex flex-wrap gap-3">
              {tints.map((c, i) => (
                <button
                  key={TINT_NAMES[i]}
                  type="button"
                  aria-label={TINT_NAMES[i]}
                  aria-pressed={tint === i}
                  title={TINT_NAMES[i]}
                  onClick={() => setDraft({ style: "glyph", glyph, tint: i })}
                  className={`size-11 md:size-9 rounded-full cursor-pointer ${
                    tint === i ? "ring-2 ring-[var(--text-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]" : ""
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>
        </>
      ) : (
        <div>
          <span className={`block mb-3 ${labelText}`}>From your email, or a random one</span>
          <div className="grid grid-cols-4 justify-items-center gap-3 w-fit sm:flex sm:flex-wrap">
            <button
              type="button"
              aria-label="From your email"
              aria-pressed={!draft.seed}
              title="From your email"
              onClick={() => setDraft({ style: draft.style })}
              className={tileButton(!draft.seed)}
            >
              <Avatar choice={{ style: draft.style }} size={48} />
            </button>
            {rolls.map((seed, i) => (
              <button
                key={seed}
                type="button"
                aria-label={`Random ${i + 1}`}
                aria-pressed={draft.seed === seed}
                onClick={() => setDraft({ style: draft.style, seed })}
                className={tileButton(draft.seed === seed)}
              >
                <Avatar choice={{ style: draft.style, seed }} size={48} />
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => setRolls(dealSeeds())} className={secondaryButton}>
              <Dices className="w-5 h-5" strokeWidth={1.75} />
              Roll
            </button>
            {draft.seed && (
              <button type="button" onClick={() => setDraft({ style: draft.style })} className={secondaryButton}>
                Use my email
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** "Your avatar": choose a glyph, or a drawing from your email, or roll a random one. */
export const AvatarPickerModal: React.FC<AvatarPickerModalProps> = ({ isOpen, onClose }) => {
  const saved = useMyAvatar();
  const [draft, setDraft] = useState<AvatarChoice>(saved);

  // Start from what is saved each time the picker opens.
  useEffect(() => {
    if (isOpen) setDraft(saved);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const glyph = draft.glyph && AVATAR_GLYPHS[draft.glyph] ? draft.glyph : DEFAULT_GLYPH;
  const tint = draft.tint ?? 0;

  const save = () => {
    setAvatarPref(draft.style === "glyph" ? { style: "glyph", glyph, tint } : { style: draft.style, seed: draft.seed });
    onClose();
  };

  return (
    <div className={modalOverlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="avatar-modal-title"
        className="w-full md:max-w-xl bg-surface elevation-3 rounded-t-2xl md:rounded-2xl overflow-hidden flex flex-col max-h-[92dvh] md:max-h-[90vh] pb-[env(safe-area-inset-bottom)] animate-in sheet-enter"
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-2 md:px-8 md:pt-8">
          <div className="min-w-0">
            <h2 id="avatar-modal-title" className="font-display text-xl md:text-2xl font-semibold text-main">
              Your avatar
            </h2>
            <p className="text-sm text-sub mt-1">Shown beside your name across Folio, on every device.</p>
          </div>
          <button type="button" onClick={onClose} className={iconButton} aria-label="Close">
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 md:px-8 pb-6">
          <AvatarPickerBody draft={draft} setDraft={setDraft} />
        </div>

        <div className="px-6 md:px-8 py-4 flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="button" onClick={save} className={primaryButton}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
};
