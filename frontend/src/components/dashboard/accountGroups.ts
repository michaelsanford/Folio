import { accountFamily, isAssetAccount } from "../../constants/canadianAccountTypes";
import type { Account, AccountType, FxRates } from "../../types";
import { HOME_RATES } from "../../utils/householdTotals";

export type OwnGroupKey = "home" | "registered" | "investments" | "cash" | "vehicles" | "other_assets" | "credits";
export type OweGroupKey = "mortgage" | "credit_lines" | "cards" | "vehicle_loans" | "other_loans" | "overdrawn";
export type GroupKey = OwnGroupKey | OweGroupKey;

export interface GroupedAccount {
  account: Account;
  /** Size in the household currency; never negative. */
  value: number;
}

export interface AccountGroup {
  key: GroupKey;
  label: string;
  color: string;
  total: number;
  /** Largest first. */
  accounts: GroupedAccount[];
}

export interface AccountSide {
  total: number;
  groups: AccountGroup[];
}

export interface AccountsPictureData {
  own: AccountSide;
  owe: AccountSide;
  netWorth: number;
  /** Accounts in a currency without a known rate: they can't be drawn to scale. */
  unconverted: Account[];
  hiddenCount: number;
  /** Some balance is below zero, so it sits on the opposite side to its type. */
  crossed: boolean;
}

/**
 * Colours come from the theme's category tokens, some softened towards the page
 * or deepened towards the text. The set and its order were checked in all 20
 * theme modes: segments that can sit next to each other, even with one group
 * missing between them, stay apart with colour-blind vision (OKLab ΔE ≥ 7.5)
 * and normal vision (≥ 14). A home and its mortgage share a colour.
 */
const soft = (token: string) => `color-mix(in srgb, var(--cat-${token}) 70%, var(--bg-canvas))`;
const deep = (token: string) => `color-mix(in srgb, var(--cat-${token}) 50%, var(--text-primary))`;
const plain = (token: string) => `var(--cat-${token})`;

type GroupDef<K> = readonly [key: K, label: string, color: string];

const OWN_GROUPS: ReadonlyArray<GroupDef<OwnGroupKey>> = [
  ["home", "Home", soft("indigo")],
  ["registered", "Registered investments", deep("green")],
  ["investments", "Other investments", soft("olive")],
  ["cash", "Cash", plain("blue")],
  ["vehicles", "Vehicles", soft("magenta")],
  ["other_assets", "Other", plain("green")],
  ["credits", "Owed back to you", deep("plum")],
];

const OWE_GROUPS: ReadonlyArray<GroupDef<OweGroupKey>> = [
  ["mortgage", "Mortgage", soft("indigo")],
  ["credit_lines", "Lines of credit", deep("brown")],
  ["cards", "Credit cards", soft("olive")],
  ["vehicle_loans", "Vehicle loans", plain("blue")],
  ["other_loans", "Other loans", plain("green")],
  ["overdrawn", "Accounts below zero", soft("magenta")],
];

const ownGroup = (type: AccountType): OwnGroupKey => {
  if (type === "REAL_ESTATE") return "home";
  if (type === "VEHICLE_ASSET") return "vehicles";
  switch (accountFamily(type)) {
    case "REGISTERED":
      return "registered";
    case "INVESTMENT":
      return "investments";
    case "CASH":
      return "cash";
    default:
      return "other_assets";
  }
};

const oweGroup = (type: AccountType): OweGroupKey => {
  switch (type) {
    case "MORTGAGE":
      return "mortgage";
    case "LINE_OF_CREDIT":
      return "credit_lines";
    case "CREDIT_CARD":
      return "cards";
    case "VEHICLE_LOAN":
      return "vehicle_loans";
    default:
      return "other_loans";
  }
};

/**
 * Sorts accounts into what is owned and what is owed. A balance below zero
 * changes sides: an overdrawn account is a debt, an overpaid card is money
 * owed back. Every size is then positive, and own minus owe is still net worth.
 */
export function groupAccounts(
  accounts: Account[],
  hiddenAccountIds: readonly string[] = [],
  rates: FxRates = HOME_RATES,
): AccountsPictureData {
  const hidden = new Set(hiddenAccountIds);
  const members = new Map<GroupKey, GroupedAccount[]>();
  const unconverted: Account[] = [];
  let hiddenCount = 0;
  let crossed = false;

  for (const account of accounts) {
    if (hidden.has(account.id)) {
      hiddenCount += 1;
      continue;
    }
    const rate = rates[(account.currency || "CAD").toUpperCase()];
    if (rate === undefined) {
      unconverted.push(account);
      continue;
    }
    const value = account.current_balance * rate;
    const isAsset = isAssetAccount(account.type);
    const below = value < 0;
    crossed ||= below;
    const key: GroupKey = isAsset
      ? below
        ? "overdrawn"
        : ownGroup(account.type)
      : below
        ? "credits"
        : oweGroup(account.type);
    const group = members.get(key) ?? [];
    group.push({ account, value: Math.abs(value) });
    members.set(key, group);
  }

  const side = (defs: ReadonlyArray<GroupDef<GroupKey>>): AccountSide => {
    const groups = defs.flatMap(([key, label, color]) => {
      const inGroup = members.get(key);
      if (!inGroup) return [];
      inGroup.sort((a, b) => b.value - a.value);
      return [{ key, label, color, total: inGroup.reduce((sum, a) => sum + a.value, 0), accounts: inGroup }];
    });
    return { total: groups.reduce((sum, g) => sum + g.total, 0), groups };
  };

  const own = side(OWN_GROUPS);
  const owe = side(OWE_GROUPS);
  return { own, owe, netWorth: own.total - owe.total, unconverted, hiddenCount, crossed };
}

/** `value` as a percentage of `max`, for a bar's length. */
export const barLength = (value: number, max: number): number =>
  max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;

/** A group's share of its side in percent; null when there is no whole. */
export const shareOf = (value: number, total: number): number | null => (total > 0 ? (value / total) * 100 : null);
