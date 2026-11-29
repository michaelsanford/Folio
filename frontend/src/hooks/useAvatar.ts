import { useSyncExternalStore } from "react";
import { DEFAULT_AVATAR, getAvatarPref, subscribeAvatarPref, type AvatarChoice } from "../utils/avatarPref";
import { getAvatarPalette, subscribeAvatarPalette, type AvatarPalette } from "../components/common/avatar/palette";
import { useSession } from "./useSession";

/** The saved avatar choice, or null if never chosen. */
export const useAvatarPref = (): AvatarChoice | null =>
  useSyncExternalStore(subscribeAvatarPref, getAvatarPref, getAvatarPref);

/** The live theme colours avatars are drawn in. */
export const useAvatarPalette = (): AvatarPalette =>
  useSyncExternalStore(subscribeAvatarPalette, getAvatarPalette, getAvatarPalette);

/** What "from your email" draws from: the email, or the sign-in key when there is none. */
export const useEmailSeed = (): string => {
  const me = useSession().me;
  return me?.email || me?.user_key || "folio";
};

/** The signed-in person's avatar: their choice, else a card stack from their email. */
export const useMyAvatar = (): AvatarChoice => useAvatarPref() ?? DEFAULT_AVATAR;
