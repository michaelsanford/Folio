import React, { useEffect, useId, useRef, useState } from "react";
import { AVATAR_GLYPHS, DEFAULT_GLYPH } from "../common/avatar/glyphs";
import { useMyAvatar } from "../../hooks/useAvatar";
import { useSession } from "../../hooks/useSession";
import { setAvatarPref, type AvatarChoice } from "../../utils/avatarPref";
import { Dialog } from "../common/Dialog";
import { chipTab, primaryButton, secondaryButton } from "../common/ui";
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

  const baseId = useId();
  const tabRefs = useRef<Record<ProfileTab, HTMLButtonElement | null>>({ avatar: null, passkeys: null });

  if (!isOpen) return null;

  const glyph = draft.glyph && AVATAR_GLYPHS[draft.glyph] ? draft.glyph : DEFAULT_GLYPH;
  const tint = draft.tint ?? 0;

  const saveAvatar = () => {
    setAvatarPref(
      draft.style === "glyph" ? { style: "glyph", glyph, tint } : { style: draft.style, seed: draft.seed }
    );
    onClose();
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    const order: ProfileTab[] = ["avatar", "passkeys"];
    const i = order.indexOf(tab);
    let next: ProfileTab | null = null;
    if (e.key === "ArrowRight") next = order[(i + 1) % order.length];
    else if (e.key === "ArrowLeft") next = order[(i - 1 + order.length) % order.length];
    else if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[order.length - 1];
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current[next]?.focus();
  };

  const onPasskeys = tab === "passkeys" && showPasskeys;
  const tabId = (t: ProfileTab) => `${baseId}-tab-${t}`;
  const panelId = (t: ProfileTab) => `${baseId}-panel-${t}`;
  const tabs: ReadonlyArray<readonly [ProfileTab, string]> = [
    ["avatar", "Avatar"],
    ["passkeys", "Passkeys"],
  ];

  return (
    <Dialog
      title={showPasskeys ? "Your profile" : "Your avatar"}
      description={
        onPasskeys
          ? "Passkeys let you unlock Folio in one step with your device."
          : "Shown beside your name across Folio, on every device."
      }
      size="lg"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        onPasskeys ? (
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
        )
      }
    >
      {showPasskeys && (
        <div
          role="tablist"
          aria-label="Profile sections"
          className="flex flex-wrap items-end gap-x-1 border-b border-subtle mb-4"
        >
          {tabs.map(([t, label]) => (
            <button
              key={t}
              ref={(el) => {
                tabRefs.current[t] = el;
              }}
              type="button"
              role="tab"
              id={tabId(t)}
              aria-selected={tab === t}
              aria-controls={panelId(t)}
              tabIndex={tab === t ? 0 : -1}
              onClick={() => setTab(t)}
              onKeyDown={onTabKey}
              className={`-mb-px ${chipTab(tab === t)}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {showPasskeys ? (
        <div role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
          {onPasskeys ? <PasskeysPanel /> : <AvatarPickerBody draft={draft} setDraft={setDraft} />}
        </div>
      ) : (
        <AvatarPickerBody draft={draft} setDraft={setDraft} />
      )}
    </Dialog>
  );
};
