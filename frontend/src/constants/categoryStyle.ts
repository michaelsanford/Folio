import {
  Baby,
  Banknote,
  BookOpen,
  Briefcase,
  Building2,
  Bus,
  Car,
  Coffee,
  CreditCard,
  Droplet,
  Dumbbell,
  Film,
  Flame,
  Fuel,
  Gamepad2,
  Gift,
  GraduationCap,
  HandHeart,
  HeartPulse,
  House,
  Landmark,
  Music,
  PartyPopper,
  PawPrint,
  Percent,
  PiggyBank,
  Pill,
  Plane,
  ReceiptText,
  Repeat,
  Scissors,
  Shield,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sofa,
  Sprout,
  Ticket,
  TrainFront,
  TrendingUp,
  Tv,
  Utensils,
  Wifi,
  Wrench,
  Zap,
  type LucideIcon,
} from "lucide-react";

/**
 * A category's colour and icon, as the design system names them. Mirrors
 * backend/app/core/category_style.py; the colours are the cat-* tokens in
 * index.css, which colour a category's icon only, never text or a fill.
 */
export const CATEGORY_COLORS = [
  "green",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "plum",
  "magenta",
  "brown",
  "olive",
  "slate",
] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export const CATEGORY_COLOR_LABELS: Record<CategoryColor, string> = {
  green: "Green",
  teal: "Teal",
  cyan: "Cyan",
  sky: "Sky",
  blue: "Blue",
  indigo: "Indigo",
  violet: "Violet",
  plum: "Plum",
  magenta: "Magenta",
  brown: "Brown",
  olive: "Olive",
  slate: "Slate",
};

/** Name → Lucide component, imported one by one so unused icons tree-shake. */
export const CATEGORY_ICON_COMPONENTS = {
  "shopping-cart": ShoppingCart,
  "shopping-bag": ShoppingBag,
  utensils: Utensils,
  coffee: Coffee,
  car: Car,
  fuel: Fuel,
  bus: Bus,
  "train-front": TrainFront,
  plane: Plane,
  house: House,
  sofa: Sofa,
  zap: Zap,
  droplet: Droplet,
  flame: Flame,
  wifi: Wifi,
  smartphone: Smartphone,
  tv: Tv,
  "paw-print": PawPrint,
  "heart-pulse": HeartPulse,
  pill: Pill,
  baby: Baby,
  "graduation-cap": GraduationCap,
  "book-open": BookOpen,
  dumbbell: Dumbbell,
  shirt: Shirt,
  scissors: Scissors,
  gift: Gift,
  "party-popper": PartyPopper,
  film: Film,
  music: Music,
  "gamepad-2": Gamepad2,
  ticket: Ticket,
  wrench: Wrench,
  shield: Shield,
  banknote: Banknote,
  briefcase: Briefcase,
  "hand-heart": HandHeart,
  sprout: Sprout,
  repeat: Repeat,
  "credit-card": CreditCard,
  percent: Percent,
  "building-2": Building2,
  landmark: Landmark,
  "piggy-bank": PiggyBank,
  "receipt-text": ReceiptText,
  "trending-up": TrendingUp,
} as const satisfies Record<string, LucideIcon>;

export type CategoryIcon = keyof typeof CATEGORY_ICON_COMPONENTS;
export const CATEGORY_ICONS = Object.keys(CATEGORY_ICON_COMPONENTS) as CategoryIcon[];

/** Spoken names for the icons ("Shopping cart"), from their ids. */
export const categoryIconLabel = (icon: CategoryIcon): string => {
  const words = icon.replace(/-\d+$/, "").replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const DEFAULT_CATEGORY_COLOR: CategoryColor = "slate";
export const DEFAULT_CATEGORY_ICON: CategoryIcon = "receipt-text";

export const isCategoryColor = (value: unknown): value is CategoryColor =>
  typeof value === "string" && (CATEGORY_COLORS as readonly string[]).includes(value);

export const isCategoryIcon = (value: unknown): value is CategoryIcon =>
  typeof value === "string" && value in CATEGORY_ICON_COMPONENTS;

/** A stored colour, or the default if it isn't one of the twelve. */
export const categoryColor = (value: unknown): CategoryColor =>
  isCategoryColor(value) ? value : DEFAULT_CATEGORY_COLOR;

export const categoryIcon = (value: unknown): CategoryIcon => (isCategoryIcon(value) ? value : DEFAULT_CATEGORY_ICON);

/** The utility that sets a category colour on an icon. */
export const categoryColorClass = (color: unknown): string => `text-cat-${categoryColor(color)}`;

/** The CSS variable behind a category colour, for places that need a value (charts). */
export const categoryColorVar = (color: unknown): string => `var(--cat-${categoryColor(color)})`;

/**
 * Concrete colour for canvas drawing (ECharts can't read CSS variables). Read
 * from the root element, so it follows the active theme at call time.
 */
export const resolveCategoryColor = (color: unknown, root: Element = document.documentElement): string => {
  const value = getComputedStyle(root).getPropertyValue(`--cat-${categoryColor(color)}`).trim();
  return value || "#59677a";
};
