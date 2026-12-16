import React, { useId, useMemo } from "react";
import type { AvatarChoice } from "../../../utils/avatarPref";
import { useAvatarPalette, useEmailSeed } from "../../../hooks/useAvatar";
import { AVATAR_GLYPHS, DEFAULT_GLYPH } from "./glyphs";
import { GENERATORS } from "./generators";
import { avatarTints, mix } from "./palette";
import { rngFor } from "./seed";

interface AvatarProps {
  choice: AvatarChoice;
  /** Width and height in px. */
  size: number;
  /** Accessible name; leave empty when the avatar sits inside a labelled control. */
  label?: string;
  className?: string;
}

/**
 * A person's avatar, drawn in the browser in the current theme's colours:
 * a chosen glyph, or a card stack, rosette or candle chart from a seed (their
 * email unless they rolled one).
 */
export const Avatar: React.FC<AvatarProps> = ({ choice, size, label, className = "" }) => {
  const P = useAvatarPalette();
  const emailSeed = useEmailSeed();
  const clip = `avatar-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const seed = choice.seed ?? emailSeed;

  const style = choice.style;
  const markup = useMemo(
    () => (style === "glyph" ? "" : GENERATORS[style](P, rngFor(style, seed))),
    [style, seed, P]
  );

  const a11y = label ? { role: "img", "aria-label": label } : { "aria-hidden": true as const };
  const common = {
    viewBox: "0 0 100 100",
    width: size,
    height: size,
    className: `shrink-0 rounded-full ${className}`,
    ...a11y,
  };

  if (choice.style === "glyph") {
    const name = choice.glyph && AVATAR_GLYPHS[choice.glyph] ? choice.glyph : DEFAULT_GLYPH;
    const Icon = AVATAR_GLYPHS[name];
    const tint = avatarTints(P)[choice.tint ?? 0] ?? P.accent;
    return (
      <svg {...common}>
        <circle cx="50" cy="50" r="50" fill={mix(tint, P.surface, 0.82)} />
        <circle cx="50" cy="50" r="47.5" fill="none" stroke={mix(tint, P.surface, 0.55)} strokeWidth="1.5" />
        <Icon x={24} y={24} width={52} height={52} color={tint} strokeWidth={1.7} />
      </svg>
    );
  }

  return (
    <svg {...common}>
      <defs>
        <clipPath id={clip}>
          <circle cx="50" cy="50" r="50" />
        </clipPath>
      </defs>
      {/* Numbers and theme colours only, from our own generators: no user text. */}
      <g clipPath={`url(#${clip})`} dangerouslySetInnerHTML={{ __html: markup }} />
    </svg>
  );
};
