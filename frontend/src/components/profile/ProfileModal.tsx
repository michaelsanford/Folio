import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { AVATAR_GLYPHS, DEFAULT_GLYPH } from "../common/avatar/glyphs";
import { useMyAvatar } from "../../hooks/useAvatar";
import { useSession } from "../../hooks/useSession";
import { setAvatarPref, type AvatarChoice } from "../../utils/avatarPref";
import { chipTab, iconButton, modalOverlay, primaryButton, secondaryButton } from "../common/ui";
import { AvatarPickerBody } from "./AvatarPickerModal";
import { PasskeysPanel } from "./PasskeysPanel";

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type ProfileTab = "avatar" | "passkeys";

/** "Your profile": Avatar customization and (in Cognito mode) Passkeys management. */
export const ProfileModal: React.FC<ProfileModalProps> = ({ isOpen, onClose }) => {
  const { me } = useSession();
  const showPasskeys = !!me?.shared_household;
  const saved = useMyAvatar();
  const [tab, setTab] = useState<ProfileTab>("avatar");
  const [draft, setDraft] = useState<AvatarChoice>(saved);

  useEffect(() => {
    if (isOpen) {
      setTab("avatar");
      setDraft(saved);
    }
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

  const saveAvatar = () => {
    setAvatarPref(
      draft.style === "glyph" ? { style: "glyph", glyph, tint } : { style: draft.style, seed: draft.seed }
    );
    onClose();
  };

  return (
    <div className={modalOverlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
        className="w-full md:max-w-xl bg-surface elevation-3 rounded-t-2xl md:rounded-2xl overflow-hidden flex flex-col max-h-[92dvh] md:max-h-[90vh] pb-[env(safe-area-inset-bottom)] animate-in sheet-enter"
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-2 md:px-8 md:pt-8">
          <div className="min-w-0">
            <h2 id="profile-modal-title" className="font-display text-xl md:text-2xl font-semibold text-main">
              {showPasskeys ? "Your profile" : "Your avatar"}
            </h2>
            <p className="text-sm text-sub mt-1">
              {tab === "passkeys" && showPasskeys
                ? "Passkeys let you unlock Folio in one step with your device."
                : "Shown beside your name across Folio, on every device."}
            </p>
          </div>
          <button type="button" onClick={onClose} className={iconButton} aria-label="Close">
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>

        {showPasskeys && (
          <div className="px-6 md:px-8 pt-2">
            <div role="tablist" aria-label="Profile sections" className="flex flex-wrap items-end gap-x-1 border-b border-subtle">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "avatar"}
                onClick={() => setTab("avatar")}
                className={`-mb-px ${chipTab(tab === "avatar")}`}
              >
                Avatar
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "passkeys"}
                onClick={() => setTab("passkeys")}
                className={`-mb-px ${chipTab(tab === "passkeys")}`}
              >
                Passkeys
              </button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto overflow-x-hidden px-6 md:px-8 pb-6 pt-3">
          {tab === "passkeys" && showPasskeys ? (
            <PasskeysPanel />
          ) : (
            <AvatarPickerBody draft={draft} setDraft={setDraft} />
          )}
        </div>

        <div className="px-6 md:px-8 py-4 flex flex-wrap justify-end gap-2">
          {tab === "passkeys" && showPasskeys ? (
            <button type="button" onClick={onClose} className={primaryButton}>
              Done
            </button>
          ) : (
            <>
              <button type="button" onClick={onClose} className={secondaryButton}>
                Cancel
              </button>
              <button type="button" onClick={saveAvatar} className={primaryButton}>
                Save
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
