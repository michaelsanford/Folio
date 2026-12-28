import React from "react";

interface RuleSwitchProps {
  on: boolean;
  /** Names the rule: the switch's state says on or off. */
  label: string;
  /** While the change is saving; still focusable, so focus isn't lost. */
  busy?: boolean;
  onToggle: () => void;
}

/** Turns a rule on or off. The word beside the track says which, not colour alone. */
export const RuleSwitch: React.FC<RuleSwitchProps> = ({ on, label, busy, onToggle }) => (
  <button
    type="button"
    role="switch"
    aria-checked={on}
    aria-label={label}
    aria-disabled={busy || undefined}
    onClick={() => !busy && onToggle()}
    className={`min-h-11 min-w-11 md:min-h-9 inline-flex flex-wrap items-center gap-2 text-sm text-main cursor-pointer ${
      busy ? "opacity-50" : ""
    }`}
  >
    <span
      aria-hidden="true"
      className={`relative h-5 w-9 shrink-0 rounded-full border-2 ${
        on ? "border-[var(--accent-primary)] bg-accent-main" : "border-control bg-surface-subtle"
      }`}
    >
      <span
        className={`absolute top-0.5 size-3 rounded-full transition-[left] ${
          on ? "left-[1.125rem] bg-[var(--bg-surface)]" : "left-0.5 bg-[var(--text-muted)]"
        }`}
      />
    </span>
    <span>{on ? "On" : "Off"}</span>
  </button>
);
