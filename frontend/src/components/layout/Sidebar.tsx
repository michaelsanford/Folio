import React from "react";
import { LogOut, Palette, PanelLeftClose, PanelLeftOpen, RefreshCw, Users, type LucideIcon } from "lucide-react";
import { FolioMark } from "../common/FolioMark";
import { Figures } from "../common/Figures";
import { joinNaturally } from "../../utils/format";
import { MemberAvatar, type MemberLike } from "../common/MemberName";

export interface SidebarNavItem<Id extends string> {
  id: Id;
  label: string;
  icon: LucideIcon;
}

export interface SidebarProps<Id extends string> {
  items: SidebarNavItem<Id>[];
  active: Id;
  onNavigate: (id: Id) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  netWorth: number;
  assets: number;
  /** Owed is positive; shown as a positive amount labelled Debt. */
  debt: number;
  /** Currencies the totals leave out because no exchange rate is known yet. */
  unconverted?: string[];
  /** You: avatar and name at the foot. */
  me: MemberLike;
  /** No household yet: the Household item reads "Add household". */
  hasHousehold: boolean;
  onHousehold?: () => void;
  onAppearance: () => void;
  onProfile: () => void;
  onSignOut?: () => void;
  updateReady?: boolean;
  updating?: boolean;
  onApplyUpdate?: () => void;
}

// 44px targets in the rail, 40px rows when expanded.
const railButton =
  "relative w-12 h-11 shrink-0 flex items-center justify-center rounded-lg text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer";
const rowButton =
  "w-full min-h-10 flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-left text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer";
const iconButton =
  "size-9 shrink-0 flex items-center justify-center rounded-lg text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer";

const updateButton =
  "rounded-lg bg-accent-main text-accent-contrast transition-[filter,transform] enabled:hover:brightness-110 enabled:active:scale-[0.98] enabled:cursor-pointer disabled:cursor-progress";
const spinning = "animate-spin motion-reduce:animate-none";
const updateLabel = (updating: boolean) => (updating ? "Updating Folio. It will reload" : "Update available. Reload");

/**
 * Desktop and tablet navigation: expanded (256px) or a 72px rail. Net worth
 * leads a Figures stack with Assets and Debt as aligned rows. The foot, above
 * a hairline: Household, Appearance, then you (avatar and name) with Sign out.
 * Appearance is a word, not a setting: the palette's name, a swatch and the
 * light/dark switch live in Appearance, never here. Nothing truncates.
 */
export function Sidebar<Id extends string>({
  items,
  active,
  onNavigate,
  collapsed,
  onCollapsedChange,
  netWorth,
  assets,
  debt,
  unconverted = [],
  me,
  hasHousehold,
  onHousehold,
  onAppearance,
  onProfile,
  onSignOut,
  updateReady = false,
  updating = false,
  onApplyUpdate,
}: SidebarProps<Id>) {
  const householdLabel = hasHousehold ? "Household" : "Add household";

  return (
    <aside
      data-testid="desktop-sidebar"
      data-collapsed={collapsed ? "true" : "false"}
      className={`hidden md:flex flex-col bg-sidebar shrink-0 select-none overflow-hidden transition-[width] duration-200 ease-out motion-reduce:transition-none ${
        collapsed ? "w-[72px]" : "w-64"
      }`}
    >
      {/* Brand and collapse */}
      {collapsed ? (
        <div className="flex flex-col items-center pt-3 pb-2 px-2 gap-2">
          <span title="Folio" aria-label="Folio" className="flex">
            <FolioMark className="w-7 h-7" />
          </span>
          <button
            type="button"
            onClick={() => onCollapsedChange(false)}
            className={railButton}
            title="Expand sidebar"
            aria-label="Expand sidebar"
            aria-expanded={false}
          >
            <PanelLeftOpen className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
          <div aria-live="polite" className="contents">
            {updateReady && (
              <button
                type="button"
                onClick={onApplyUpdate}
                disabled={updating}
                aria-busy={updating}
                className={`${updateButton} w-12 h-11 flex items-center justify-center`}
                title={updateLabel(updating)}
                aria-label={updateLabel(updating)}
              >
                <RefreshCw className={`w-6 h-6 ${updating ? spinning : ""}`} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between h-14 px-4 gap-2">
          <div className="flex items-center gap-2.5 shrink-0">
            <FolioMark className="w-7 h-7" />
            <span className="text-base font-semibold text-main leading-none">Folio</span>
          </div>
          <button
            type="button"
            onClick={() => onCollapsedChange(true)}
            className={iconButton}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            aria-expanded={true}
          >
            <PanelLeftClose className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* New build waiting */}
      {!collapsed && (
        <div aria-live="polite" className={updateReady ? "mx-3 mb-3" : undefined}>
          {updateReady && (
            <button
              type="button"
              onClick={onApplyUpdate}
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
          )}
        </div>
      )}

      {/* The numbers that follow you everywhere */}
      {!collapsed && (
        <div className="mx-3 mb-6 px-3 py-2" data-testid="sidebar-figures">
          <Figures
            cents={false}
            items={[
              { label: "Net worth", value: netWorth, strong: true },
              { label: "Assets", value: assets, tone: "plain" },
              { label: "Debt", value: debt, tone: "plain" },
            ]}
          />
          {unconverted.length > 0 && (
            <p className="mt-2 text-sm text-sub break-words">
              Not included: {joinNaturally(unconverted)} (no exchange rate yet)
            </p>
          )}
        </div>
      )}

      {/* Navigation */}
      <nav
        className={`flex-1 flex flex-col gap-1 overflow-y-auto ${collapsed ? "px-2 items-center" : "px-3"}`}
        aria-label="Main"
      >
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              aria-current={isActive ? "page" : undefined}
              aria-label={collapsed ? item.label : undefined}
              title={collapsed ? item.label : undefined}
              className={`relative shrink-0 flex items-center rounded-lg transition-colors cursor-pointer ${
                collapsed ? "w-12 h-11 justify-center" : "w-full min-h-10 py-2 gap-3 px-3 text-sm text-left"
              } ${isActive ? "text-main font-semibold" : "text-sub hover:text-main bg-surface-hover"}`}
            >
              {isActive && <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full bg-accent-main" />}
              <Icon
                className={`${collapsed ? "w-6 h-6" : "w-5 h-5"} shrink-0 ${isActive ? "text-main" : "text-sub"}`}
                strokeWidth={1.5}
                aria-hidden="true"
              />
              {!collapsed && <span className="min-w-0 break-words">{item.label}</span>}
            </button>
          );
        })}
      </nav>

      {/* Foot: Household, Appearance, then you */}
      <div
        className={`mt-4 border-t border-subtle ${collapsed ? "p-2 flex flex-col items-center gap-1.5" : "p-3 flex flex-col gap-1"}`}
        data-testid="sidebar-foot"
      >
        {onHousehold &&
          (collapsed ? (
            <button type="button" onClick={onHousehold} className={railButton} title={householdLabel} aria-label={householdLabel}>
              <Users className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" onClick={onHousehold} className={rowButton}>
              <Users className="w-5 h-5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span className="min-w-0 break-words">{householdLabel}</span>
            </button>
          ))}
        {collapsed ? (
          <button type="button" onClick={onAppearance} className={railButton} title="Appearance" aria-label="Appearance">
            <Palette className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" onClick={onAppearance} className={rowButton}>
            <Palette className="w-5 h-5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>Appearance</span>
          </button>
        )}

        {collapsed ? (
          <>
            <button type="button" onClick={onProfile} className={railButton} title="Your profile" aria-label="Your profile">
              <MemberAvatar member={me} size={28} self />
            </button>
            {onSignOut && (
              <button type="button" onClick={onSignOut} className={railButton} title="Sign out" aria-label="Sign out">
                <LogOut className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
          </>
        ) : (
          <div className="mt-1 flex items-center gap-1">
            <button
              type="button"
              onClick={onProfile}
              className="flex-1 min-w-0 min-h-10 flex items-center gap-2.5 px-2 py-1.5 rounded-lg text-sm text-main text-left bg-surface-hover transition-colors cursor-pointer"
              title="Your profile"
            >
              <MemberAvatar member={me} size={28} self />
              <span className="min-w-0 break-words">{me.name}</span>
            </button>
            {onSignOut && (
              <button type="button" onClick={onSignOut} className={iconButton} title="Sign out" aria-label="Sign out">
                <LogOut className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
