import {
  ChartColumn,
  Landmark,
  LayoutDashboard,
  PiggyBank,
  ReceiptText,
  Sliders,
  Target,
  TrendingUp,
  UploadCloud,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { NavTab } from "../utils/route";

export interface NavItemDefinition {
  id: NavTab;
  label: string;
  icon: LucideIcon;
  editorOnly?: boolean;
}

/** Number of leading visible items shown in the mobile bottom bar. */
export const MOBILE_BOTTOM_NAV_COUNT = 5;

export const NAV_ITEMS: readonly NavItemDefinition[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "accounts", label: "Accounts", icon: Wallet },
  { id: "ledger", label: "Ledger", icon: ReceiptText },
  { id: "budgeting", label: "Budget", icon: PiggyBank },
  { id: "goals", label: "Goals", icon: Target },
  { id: "reports", label: "Reports", icon: ChartColumn },
  { id: "loans", label: "Loans", icon: Landmark },
  { id: "investments", label: "Investments", icon: TrendingUp },
  // View-only people cannot import or change rules.
  { id: "ingestion", label: "Import", icon: UploadCloud, editorOnly: true },
  { id: "rules", label: "Rules", icon: Sliders, editorOnly: true },
];

export const DEFAULT_NAV_ORDER: readonly NavTab[] = NAV_ITEMS.map((item) => item.id);

export const NAV_ITEM_BY_ID: Record<NavTab, NavItemDefinition> = Object.fromEntries(
  NAV_ITEMS.map((item) => [item.id, item])
) as Record<NavTab, NavItemDefinition>;
