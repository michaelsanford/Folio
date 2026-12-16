import React from "react";
import { Wallet, Palette } from "lucide-react";
import type { AccountType } from "../../types";
import { getAccountTypeMeta } from "../../constants/canadianAccountTypes";
import { ICON_MAP, getColorSwatch } from "../../constants/iconPalette";

interface AccountIconProps {
  type: AccountType;
  icon?: string | null;
  color?: string | null;
  size?: "xs" | "sm" | "md" | "lg" | "xl" | "2xl";
  className?: string;
  showBackground?: boolean;
  editable?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
}

export const AccountIcon: React.FC<AccountIconProps> = ({
  type,
  icon,
  color,
  size = "md",
  className = "",
  showBackground = true,
  editable = false,
  onClick,
  title,
}) => {
  const meta = getAccountTypeMeta(type);
  const effectiveIconId = icon || meta.defaultIcon || "wallet";
  const effectiveColorHex = color || meta.defaultColor || "#10B981";
  const swatch = getColorSwatch(effectiveColorHex);

  const IconComponent = ICON_MAP[effectiveIconId] || Wallet;

  const sizeClasses = {
    xs: { icon: "w-3 h-3", container: "w-5 h-5 rounded-md", badge: "w-2 h-2 p-0.5" },
    sm: { icon: "w-3.5 h-3.5", container: "w-6 h-6 rounded-md", badge: "w-2.5 h-2.5 p-0.5" },
    md: { icon: "w-4 h-4", container: "w-8 h-8 rounded-lg", badge: "w-3 h-3 p-0.5" },
    lg: { icon: "w-6 h-6", container: "w-11 h-11 rounded-lg", badge: "w-3.5 h-3.5 p-0.5" },
    xl: { icon: "w-7 h-7", container: "w-12 h-12 rounded-xl", badge: "w-4 h-4 p-1" },
    "2xl": { icon: "w-8 h-8", container: "w-14 h-14 rounded-xl", badge: "w-4 h-4 p-1" },
  }[size];

  const defaultTitle = editable || onClick ? "Customize icon and colour" : undefined;

  if (!showBackground) {
    return (
      <button
        type="button"
        disabled={!onClick && !editable}
        onClick={onClick}
        title={title || defaultTitle}
        className={`relative inline-flex items-center justify-center ${onClick || editable ? "cursor-pointer hover:opacity-80 transition-opacity" : ""} ${className}`}
      >
        <IconComponent
        aria-hidden="true"
          className={`${sizeClasses.icon} stroke-[1.5]`}
          style={{ color: effectiveColorHex }}
        />
      </button>
    );
  }

  const containerContent = (
    <div
      className={`relative inline-flex items-center justify-center shrink-0 border transition-colors ${
        sizeClasses.container
      } ${swatch.twBg} ${swatch.twBorder} ${
        onClick || editable
          ? "cursor-pointer group-hover:ring-2 group-hover:ring-accent-main/40"
          : ""
      }`}
      style={{
        backgroundColor: `${effectiveColorHex}18`,
        borderColor: `${effectiveColorHex}30`,
      }}
    >
      <IconComponent
        aria-hidden="true"
        className={`${sizeClasses.icon} stroke-[1.5]`}
        style={{ color: effectiveColorHex }}
      />
      {editable && (
        <div
          className="absolute -bottom-1 -right-1 rounded-full bg-surface border border-default text-muted p-0.5 transition-colors group-hover:bg-accent-main group-hover:text-accent-contrast"
          title="Customize icon and colour"
        >
          <Palette className="w-2.5 h-2.5" strokeWidth={1.5} aria-hidden="true" />
        </div>
      )}
    </div>
  );

  if (onClick || editable) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title || defaultTitle}
        className={`group relative inline-flex shrink-0 cursor-pointer ${className}`}
      >
        {containerContent}
      </button>
    );
  }

  return <div className={`inline-flex shrink-0 ${className}`}>{containerContent}</div>;
};
