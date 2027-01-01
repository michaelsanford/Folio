import React from "react";

interface PriceChangeGlyphProps {
  direction: "up" | "down";
  size?: "sm" | "md";
  className?: string;
}

/** Filled stock-ticker triangle badge shared by Needs Attention and Bills. */
export const PriceChangeGlyph: React.FC<PriceChangeGlyphProps> = ({
  direction,
  size = "md",
  className = "",
}) => {
  const isUp = direction === "up";
  const box = size === "sm" ? "w-5 h-5 rounded-md" : "w-8 h-8 rounded-lg";
  const dim = size === "sm" ? 10 : 12;
  const tone = isUp ? "bg-negative-subtle text-negative" : "bg-positive-subtle text-positive";

  return (
    <span
      aria-hidden="true"
      data-glyph={isUp ? "ticker_up" : "ticker_down"}
      className={`attention-glyph shrink-0 inline-flex items-center justify-center ${box} ${tone} ${className}`.trim()}
    >
      <svg width={dim} height={dim} viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
        <polygon points={isUp ? "6,2 11,10 1,10" : "6,10 11,2 1,2"} />
      </svg>
    </span>
  );
};
