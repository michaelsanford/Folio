import React from "react";
import { Check, Plus } from "lucide-react";

export interface ChoiceOption {
  id: string;
  label: string;
  count?: number;
}

interface BaseProps {
  options: ChoiceOption[];
  /** Group name for screen readers. */
  label: string;
  /** Visible lead-in, e.g. "Show". */
  prefix?: string;
  /** Extra controls at the end of the row (a mode toggle, a count). */
  children?: React.ReactNode;
  className?: string;
}

interface SingleProps extends BaseProps {
  multiple?: false;
  value: string;
  onChange: (id: string) => void;
}

interface MultipleProps extends BaseProps {
  multiple: true;
  value: string[];
  onChange: (ids: string[]) => void;
}

export type FilterChipsProps = SingleProps | MultipleProps;

const chipClass = (on: boolean) =>
  `inline-flex min-h-11 md:min-h-8 items-center gap-1.5 rounded-md px-2.5 py-1 text-sm transition-colors cursor-pointer ${
    on ? "bg-accent-subtle text-accent-subtle font-semibold" : "text-sub hover:text-main bg-surface-hover"
  }`;

/**
 * One style for every chip row: pick one view of a list, or (multiple) toggle
 * several things on. Multiple chips show a check or a plus, so the state never
 * relies on the fill. They wrap, never scroll.
 */
export const FilterChips: React.FC<FilterChipsProps> = (props) => {
  const { options, label, prefix, children, className } = props;
  const isOn = (id: string) => (props.multiple ? props.value.includes(id) : props.value === id);
  const toggle = (id: string) => {
    if (props.multiple) {
      const next = props.value.includes(id) ? props.value.filter((v) => v !== id) : [...props.value, id];
      // Keep the options' order so the stored choice is stable.
      props.onChange(options.map((o) => o.id).filter((o) => next.includes(o)));
    } else {
      props.onChange(id);
    }
  };
  return (
    <div role="group" aria-label={label} className={`flex flex-wrap items-center gap-x-1.5 gap-y-2 ${className ?? ""}`}>
      {prefix ? (
        <span className="text-sm text-sub mr-1" aria-hidden="true">
          {prefix}
        </span>
      ) : null}
      {options.map((o) => {
        const on = isOn(o.id);
        const Mark = on ? Check : Plus;
        return (
          <button key={o.id} type="button" aria-pressed={on} className={chipClass(on)} onClick={() => toggle(o.id)}>
            {props.multiple ? <Mark size={14} strokeWidth={2} aria-hidden="true" /> : null}
            <span>{o.label}</span>
            {o.count !== undefined ? <span className="text-muted font-normal">{o.count}</span> : null}
          </button>
        );
      })}
      {children}
    </div>
  );
};

/** A two-state mode switch in a chip row (e.g. Bulk edit). */
export const ToggleChip: React.FC<{
  pressed: boolean;
  onChange: (pressed: boolean) => void;
  children: React.ReactNode;
  className?: string;
}> = ({ pressed, onChange, children, className }) => (
  <button type="button" aria-pressed={pressed} className={`${chipClass(pressed)} ${className ?? ""}`} onClick={() => onChange(!pressed)}>
    {pressed ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : null}
    {children}
  </button>
);
