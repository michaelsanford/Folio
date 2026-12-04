import React from "react";
import { Avatar } from "./avatar/Avatar";
import { useAvatarPref } from "../../hooks/useAvatar";
import { useSession } from "../../hooks/useSession";
import { inkFor, parseHex } from "../../theme/contrast";

/** Who a person is, for display: a household member or anyone with a name and colour. */
export interface MemberLike {
  id?: string | null;
  name: string;
  /** #rrggbb; anything else falls back to accent-subtle. */
  color?: string | null;
}

/** One letter below 28px, two from 28px. */
export function memberInitials(name: string, size: number): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]][0] ?? "?";
  if (size < 28) return first.toUpperCase();
  const second = words.length > 1 ? [...words[words.length - 1]][0] : [...words[0]][1];
  return `${first}${second ?? ""}`.toUpperCase();
}

export interface MemberAvatarProps {
  member: MemberLike;
  /** px: 18 in list meta, 20 in tables and pickers, 28 in the sidebar, 32 in the top bar. */
  size?: number;
  /** Only when the avatar stands alone: read aloud and shown as a tooltip. Beside a name it is decorative. */
  label?: string;
  /** This is the signed-in person even without a member record (draws their chosen avatar). */
  self?: boolean;
  className?: string;
}

/**
 * A person's face: their chosen avatar if this is you and you picked one,
 * otherwise initials on their member colour, with black or white ink picked
 * for 4.5:1.
 */
export const MemberAvatar: React.FC<MemberAvatarProps> = ({ member, size = 20, label, self = false, className = "" }) => {
  const myMemberId = useSession().me?.member_id;
  const myChoice = useAvatarPref();
  const isMe = self || (Boolean(member.id) && member.id === myMemberId);
  const a11y = label ? { role: "img" as const, "aria-label": label, title: label } : { "aria-hidden": true as const };

  if (isMe && myChoice) {
    return (
      <span {...a11y} className={`inline-flex shrink-0 ${className}`}>
        <Avatar choice={myChoice} size={size} />
      </span>
    );
  }

  const hex = member.color && parseHex(member.color) ? member.color : null;
  return (
    <span
      {...a11y}
      data-initials=""
      className={`inline-flex shrink-0 items-center justify-center rounded-full font-semibold leading-none select-none ${
        hex ? "" : "bg-accent-subtle text-accent-subtle"
      } ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.45)),
        ...(hex ? { backgroundColor: hex, color: inkFor(hex) } : {}),
      }}
    >
      {memberInitials(member.name, size)}
    </span>
  );
};

export interface MemberNameProps {
  member: MemberLike;
  size?: number;
  className?: string;
}

/** A person as avatar and name, plain text: no pill, no box. */
export const MemberName: React.FC<MemberNameProps> = ({ member, size = 20, className = "" }) => (
  <span className={`inline-flex max-w-full items-center gap-1.5 text-main break-words ${className}`}>
    <MemberAvatar member={member} size={size} />
    <span className="min-w-0">{member.name}</span>
  </span>
);
