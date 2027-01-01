import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpDown,
  Menu,
  X,
  Palette,
  Sun,
  Moon,
  LogOut,
  RefreshCw,
} from "lucide-react";
import type { Account, FxRates, HouseholdMember } from "../../types";
import { householdTotals } from "../../utils/householdTotals";
import { useTheme } from "../../context/ThemeContext";
import { ThemePickerModal } from "../common/ThemePickerModal";
import { FolioMark } from "../common/FolioMark";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";
import { useCanEdit, useSession } from "../../hooks/useSession";
import { useMyAvatar } from "../../hooks/useAvatar";
import { Avatar } from "../common/avatar/Avatar";
import { ProfileModal } from "../profile/ProfileModal";
import { onOpenProfile, type ProfileTab } from "../../utils/profileDialog";
import { MOBILE_BOTTOM_NAV_COUNT, NAV_ITEM_BY_ID } from "../../constants/navItems";
import { resolveNavOrder, useNavOrder } from "../../utils/navPrefs";
import type { NavTab } from "../../utils/route";
import { Sidebar } from "./Sidebar";

interface AppLayoutProps {
  activeTab: NavTab;
  onTabChange: (tab: NavTab) => void;
  accounts: Account[];
  /** Rates to the household currency, for the sidebar's totals. */
  fxRates?: FxRates;
  householdMembers?: HouseholdMember[];
  onManageHousehold?: () => void;
  onSignOut?: () => void;
  /** A new build is waiting (see usePwaUpdate); shows the "Update available" item. */
  updateReady?: boolean;
  /** The update was chosen and the page is about to reload: the button shows "Updating…". */
  updating?: boolean;
  onApplyUpdate?: () => void;
  children: React.ReactNode;
}

// 44px on phones (the header), the usual 36px in the sidebar.
const iconButton =
  "size-11 md:size-9 shrink-0 flex items-center justify-center rounded-lg text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer";

const Wordmark: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div
    className="flex items-center gap-2.5 shrink-0"
    title={compact ? "Folio" : undefined}
    aria-label={compact ? "Folio" : undefined}
  >
    <FolioMark className="w-7 h-7" />
    {!compact && (
      <span className="text-base font-semibold text-main leading-none">Folio</span>
    )}
  </div>
);

/** Full-width "Update available" item for the expanded sidebar and the mobile menu. */
const UpdateItem: React.FC<{ onClick?: () => void; updating?: boolean }> = ({ onClick, updating = false }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={updating}
    aria-busy={updating}
    className={`${updateButton} w-full flex items-center gap-3 px-3 py-2 text-left`}
  >
    <RefreshCw className={`w-[22px] h-[22px] shrink-0 ${updating ? spinning : ""}`} strokeWidth={2} aria-hidden="true" />
    <span className="flex flex-col min-w-0 leading-tight">
      <span className="text-sm font-semibold">{updating ? "Updating…" : "Update available"}</span>
      <span className="text-sm opacity-90">{updating ? "Folio will reload" : "Reload to update"}</span>
    </span>
  </button>
);

/** Shared look of every "Update available" button; it stays visible but inert while updating. */
const updateButton =
  "rounded-lg bg-accent-main text-accent-contrast transition-[filter,transform] enabled:hover:brightness-110 enabled:active:scale-[0.98] enabled:cursor-pointer disabled:cursor-progress";
const spinning = "animate-spin motion-reduce:animate-none";
const updateLabel = (updating: boolean) => (updating ? "Updating Folio. It will reload" : "Update available. Reload");

export const AppLayout: React.FC<AppLayoutProps> = ({
  activeTab,
  onTabChange,
  accounts,
  fxRates,
  householdMembers,
  onManageHousehold,
  onSignOut,
  updateReady = false,
  updating = false,
  onApplyUpdate,
  children,
}) => {
  const canEdit = useCanEdit();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const firstView = useRef(true);

  // A new view: land at the top of its content, on its heading if it has one.
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      return;
    }
    const main = mainRef.current;
    if (!main) return;
    const heading = main.querySelector<HTMLElement>("h1");
    if (heading) {
      if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
      heading.scrollIntoView?.({ block: "start" });
    } else {
      main.focus({ preventScroll: true });
    }
  }, [activeTab]);

  // Escape closes the mobile menu and hands focus back to its button.
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMobileMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileMenuOpen]);
  const [isThemeModalOpen, setIsThemeModalOpen] = useState(false);
  const [themeModalSection, setThemeModalSection] = useState<"navigation" | undefined>(undefined);
  /** The section "Your profile" is open on; null while it is closed. */
  const [profileTab, setProfileTab] = useState<ProfileTab | null>(null);
  useEffect(() => onOpenProfile(setProfileTab), []);
  const avatar = useMyAvatar();
  const session = useSession();
  const myMemberId = session.me?.member_id ?? null;
  const myMember = householdMembers?.find((m) => m.id === myMemberId);
  const me = {
    id: myMemberId,
    name: myMember?.name ?? session.me?.display_name ?? "You",
    color: myMember?.color,
  };
  const { resolvedMode, toggleMode, sidebarCollapsed, setSidebarCollapsed } = useTheme();
  // Views call formatMoney directly (chart axes, tooltips); remount them when number formats change.
  const formatPrefs = useFormatPrefs();
  const formatKey = JSON.stringify(formatPrefs);

  const totals = householdTotals(accounts, fxRates);

  const navOrder = useNavOrder();
  const navItems = resolveNavOrder(navOrder, canEdit).map((id) => NAV_ITEM_BY_ID[id]);

  const ModeIcon = resolvedMode === "dark" ? Sun : Moon;

  return (
    <div className="flex h-screen bg-canvas text-main overflow-hidden">
      <a
        href="#main-content"
        onClick={(e) => {
          e.preventDefault();
          mainRef.current?.focus();
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-surface focus:px-4 focus:py-2 focus:text-main focus:shadow-lg"
      >
        Skip to content
      </a>
      <Sidebar
        items={navItems}
        active={activeTab}
        onNavigate={onTabChange}
        collapsed={sidebarCollapsed}
        onCollapsedChange={setSidebarCollapsed}
        netWorth={totals.netWorth}
        assets={totals.assets}
        debt={totals.debt}
        unconverted={totals.unconverted}
        me={me}
        hasHousehold={(householdMembers?.length ?? 0) > 0}
        onHousehold={householdMembers ? onManageHousehold : undefined}
        onAppearance={() => setIsThemeModalOpen(true)}
        onProfile={() => setProfileTab("avatar")}
        onSignOut={onSignOut}
        updateReady={updateReady}
        updating={updating}
        onApplyUpdate={onApplyUpdate}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Mobile Header */}
        <header className="md:hidden flex items-center justify-between h-[calc(3.5rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)] px-4 bg-sidebar">
          <Wordmark />
          <div className="flex items-center gap-1">
            {updateReady && (
              <button
                type="button"
                onClick={onApplyUpdate}
                disabled={updating}
                aria-busy={updating}
                className={`${updateButton} size-11 flex items-center justify-center`}
                title={updateLabel(updating)}
                aria-label={updateLabel(updating)}
              >
                <RefreshCw className={`w-5 h-5 ${updating ? spinning : ""}`} strokeWidth={2} />
              </button>
            )}
            <button type="button" onClick={() => setProfileTab("avatar")} className={iconButton} aria-label="Your profile">
              <Avatar choice={avatar} size={32} />
            </button>
            <button type="button" onClick={() => setIsThemeModalOpen(true)} className={iconButton} aria-label="Appearance">
              <Palette className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <button type="button" onClick={toggleMode} className={iconButton} aria-label="Toggle colour mode">
              <ModeIcon className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <button
              ref={menuButtonRef}
              type="button"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className={iconButton}
              aria-label="Toggle navigation menu"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-menu"
            >
              {mobileMenuOpen ? (
                <X className="w-5 h-5" strokeWidth={1.75} />
              ) : (
                <Menu className="w-5 h-5" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </header>

        {/* Mobile menu */}
        {mobileMenuOpen && (
          <div id="mobile-menu" className="md:hidden relative z-30 p-3 bg-sidebar elevation-2 flex flex-col gap-0.5 animate-in fade-in slide-in-from-top-1">
            {updateReady && (
              <div className="mb-2">
                <UpdateItem
                  updating={updating}
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onApplyUpdate?.();
                  }}
                />
              </div>
            )}
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onTabChange(item.id);
                    setMobileMenuOpen(false);
                  }}
                  aria-current={isActive ? "page" : undefined}
                  className={`w-full min-h-12 py-2 flex items-center gap-3 px-3 rounded-lg text-base transition-colors ${
                    isActive ? "bg-surface-subtle text-main font-medium" : "text-sub bg-surface-hover"
                  }`}
                >
                  <Icon
                    className={`w-[22px] h-[22px] shrink-0 ${isActive ? "text-accent-main" : "text-sub"}`}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words text-left">{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setThemeModalSection("navigation");
                setIsThemeModalOpen(true);
              }}
              className="w-full min-h-12 py-2 mt-2 flex items-center gap-3 px-3 rounded-lg text-base text-sub bg-surface-hover transition-colors"
            >
              <ArrowUpDown className="w-[22px] h-[22px] text-sub" strokeWidth={1.75} aria-hidden="true" />
              Reorder menu
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                setProfileTab("avatar");
              }}
              className="w-full min-h-12 py-2 mt-1 flex items-center gap-3 px-3 rounded-lg text-base text-sub bg-surface-hover transition-colors"
            >
              <Avatar choice={avatar} size={24} />
              Your profile
            </button>
            {onSignOut && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSignOut();
                }}
                className="w-full min-h-12 py-2 mt-2 flex items-center gap-3 px-3 rounded-lg text-base text-sub bg-surface-hover transition-colors"
              >
                <LogOut className="w-[22px] h-[22px] text-sub" strokeWidth={1.75} aria-hidden="true" />
                Sign out
              </button>
            )}
          </div>
        )}

        {/* Main Body: relative, so visually hidden text inside scrolls with it instead of stretching the page. */}
        <main
          ref={mainRef}
          id="main-content"
          tabIndex={-1}
          className="relative flex-1 min-w-0 overflow-y-auto overscroll-y-contain outline-none px-5 pt-6 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:px-8 md:px-10 md:py-10 max-w-full"
        >
          <React.Fragment key={formatKey}>{children}</React.Fragment>
        </main>

        {/* Mobile Bottom Navigation */}
        <nav aria-label="Primary" className="md:hidden fixed bottom-0 left-0 right-0 z-40 flex items-stretch justify-around min-h-[calc(4.5rem+env(safe-area-inset-bottom))] pb-[env(safe-area-inset-bottom)] px-1 bg-sidebar elevation-2">
          {navItems.slice(0, MOBILE_BOTTOM_NAV_COUNT).map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                aria-current={isActive ? "page" : undefined}
                className={`flex-1 min-w-0 min-h-12 flex flex-col items-center justify-center gap-1 px-0.5 py-2 transition-colors ${
                  isActive ? "text-main font-semibold" : "text-sub"
                }`}
              >
                <Icon
                  className={`w-[22px] h-[22px] ${isActive ? "text-accent-main" : "text-sub"}`}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="max-w-full text-center leading-tight text-[clamp(0.6875rem,3.3vw,0.875rem)] [overflow-wrap:anywhere]">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Theme Picker Modal */}
      <ThemePickerModal
        isOpen={isThemeModalOpen}
        initialSection={themeModalSection}
        onClose={() => {
          setIsThemeModalOpen(false);
          setThemeModalSection(undefined);
        }}
      />
      {profileTab && (
        <ProfileModal isOpen initialTab={profileTab} onClose={() => setProfileTab(null)} />
      )}
    </div>
  );
};
