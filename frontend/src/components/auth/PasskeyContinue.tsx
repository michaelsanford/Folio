import React from "react";
import { Fingerprint } from "lucide-react";

const linkClass =
  "min-h-11 px-3 rounded-lg text-base text-sub hover:text-main disabled:opacity-50 disabled:cursor-not-allowed outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] transition-colors cursor-pointer";

interface PasskeyContinueProps {
  email: string;
  /** The browser's prompt is open, or about to be. */
  isWaiting: boolean;
  /** The passkey was accepted and the session is being set up: too late to switch. */
  isFinishing: boolean;
  onContinue: () => void;
  onUsePassword: () => void;
  onUseAnotherAccount: () => void;
  /** Shown above the button, for an error. */
  children?: React.ReactNode;
}

/** Sign-in for someone who last used a passkey in this browser: nothing to type. */
export const PasskeyContinue: React.FC<PasskeyContinueProps> = ({
  email,
  isWaiting,
  isFinishing,
  onContinue,
  onUsePassword,
  onUseAnotherAccount,
  children,
}) => (
  <div className="flex flex-col gap-4">
    <p id="passkey-continue-account" className="text-base md:text-lg text-sub">
      Continue as <span className="block text-main font-medium break-words">{email}</span>
    </p>
    {children}
    <button
      type="button"
      onClick={onContinue}
      disabled={isWaiting}
      aria-describedby="passkey-continue-account"
      autoFocus
      className="w-full h-12 px-4 rounded-lg bg-accent-main hover:bg-[var(--accent-primary-hover)] disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-accent-main text-accent-contrast text-base font-semibold flex items-center justify-center gap-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-surface)] transition-colors active:scale-[0.98] cursor-pointer"
    >
      {isWaiting ? (
        <span
          className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin"
          aria-hidden="true"
        />
      ) : (
        <Fingerprint className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
      )}
      <span>{isWaiting ? "Waiting for passkey…" : "Continue with a passkey"}</span>
    </button>
    <div className="flex flex-col">
      <button type="button" onClick={onUsePassword} disabled={isFinishing} className={linkClass}>
        Use your password
      </button>
      <button type="button" onClick={onUseAnotherAccount} disabled={isFinishing} className={linkClass}>
        Use another account
      </button>
    </div>
  </div>
);
