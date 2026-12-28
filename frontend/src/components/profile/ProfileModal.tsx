import React, { useEffect, useId, useRef, useState } from "react";
import { AVATAR_GLYPHS, DEFAULT_GLYPH } from "../common/avatar/glyphs";
import { useMyAvatar } from "../../hooks/useAvatar";
import { useSession } from "../../hooks/useSession";
import { getAboutMe } from "../../utils/aboutMe";
import { setAvatarPref, type AvatarChoice } from "../../utils/avatarPref";
import type { ProfileTab } from "../../utils/profileDialog";
import { Dialog } from "../common/Dialog";
import { chipTab, primaryButton, secondaryButton } from "../common/ui";
import { AboutYouPanel } from "./AboutYouPanel";
import { draftFrom, type AboutDraft } from "./aboutYou";
import { AvatarPickerBody } from "./AvatarPickerModal";
import { BackupPanel } from "./BackupPanel";
import { McpAccessPanel } from "./McpAccessPanel";
import { PasskeysPanel } from "./PasskeysPanel";

type Tab = ProfileTab | "backup";

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** The section to open on; the avatar unless said. */
  initialTab?: ProfileTab;
}

/** "Your profile": Avatar customization, About you, Passkeys (Cognito), and AI & MCP (when enabled), and Backup (owners). */
export const ProfileModal: React.FC<ProfileModalProps> = ({ isOpen, onClose, initialTab = "avatar" }) => {
  const { me, mcpEnabled } = useSession();
  const showPasskeys = !!me?.shared_household;
  const showMcp = !!mcpEnabled;
  const showBackup = !!me?.is_owner;
  const visibleTabs: ReadonlyArray<readonly [Tab, string]> = [
    ["avatar", "Avatar"],
    ["about", "About you"],
    ...(showPasskeys ? ([["passkeys", "Passkeys"]] as const) : []),
    ...(showMcp ? ([["mcp", "AI & MCP"]] as const) : []),
    ...(showBackup ? ([["backup", "Backup"]] as const) : []),
  ];
  const saved = useMyAvatar();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [draft, setDraft] = useState<AvatarChoice>(saved);
  const [aboutDraft, setAboutDraft] = useState<AboutDraft>(() => draftFrom(getAboutMe()));

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
      setDraft(saved);
      setAboutDraft(draftFrom(getAboutMe()));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const baseId = useId();
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({
    avatar: null,
    about: null,
    passkeys: null,
    mcp: null,
    backup: null,
  });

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
    const order = visibleTabs.map(([t]) => t);
    const i = order.indexOf(tab);
    let next: Tab | null = null;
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
  const onAbout = tab === "about";
  const onMcp = tab === "mcp" && showMcp;
  const onBackup = tab === "backup" && showBackup;
  const tabId = (t: Tab) => `${baseId}-tab-${t}`;
  const panelId = (t: Tab) => `${baseId}-panel-${t}`;

  const aboutFormId = `${baseId}-about`;

  const description = onAbout
    ? "Lets the dashboard compare your household with typical Canadian families."
    : onPasskeys
      ? "Passkeys let you unlock Folio in one step with your device."
      : onMcp
        ? "Connect Claude, Codex, Antigravity, or desktop apps to Folio and manage access."
        : onBackup
          ? "Keep your own copy of this household's records."
          : "Shown beside your name across Folio, on every device.";

  return (
    <Dialog
      title="Your profile"
      description={description}
      size="lg"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        onPasskeys || onMcp || onBackup ? (
          <button type="button" onClick={onClose} className={primaryButton}>
            Done
          </button>
        ) : (
          <>
            <button type="button" onClick={onClose} className={secondaryButton}>
              Cancel
            </button>
            {onAbout ? (
              <button type="submit" form={aboutFormId} className={primaryButton}>
                Save
              </button>
            ) : (
              <button type="button" onClick={saveAvatar} className={primaryButton}>
                Save
              </button>
            )}
          </>
        )
      }
    >
      <div
        role="tablist"
        aria-label="Profile sections"
        className="flex flex-wrap items-end gap-x-1 border-b border-subtle mb-4"
      >
        {visibleTabs.map(([t, label]) => (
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

      <div role="tabpanel" id={panelId(tab)} aria-labelledby={tabId(tab)}>
        {onAbout ? (
          <AboutYouPanel formId={aboutFormId} draft={aboutDraft} setDraft={setAboutDraft} onSaved={onClose} />
        ) : onPasskeys ? (
          <PasskeysPanel />
        ) : onMcp ? (
          <McpAccessPanel />
        ) : onBackup ? (
          <BackupPanel />
        ) : (
          <AvatarPickerBody draft={draft} setDraft={setDraft} />
        )}
      </div>
    </Dialog>
  );
};
