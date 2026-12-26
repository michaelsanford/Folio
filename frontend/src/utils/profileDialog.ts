export type ProfileTab = "avatar" | "about" | "passkeys" | "mcp";

const listeners = new Set<(tab: ProfileTab) => void>();

/** Opens "Your profile" on a tab from anywhere in the app; AppLayout shows it. */
export const openProfile = (tab: ProfileTab): void => listeners.forEach((l) => l(tab));

export const onOpenProfile = (listener: (tab: ProfileTab) => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
