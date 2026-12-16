import React from "react";
import { Dialog } from "./Dialog";

export interface SheetAction {
  label: string;
  icon?: React.ElementType;
  onSelect: () => void;
  /** Shown last, in red, set apart from the others. */
  destructive?: boolean;
  disabled?: boolean;
  /** Keep the sheet open after the action (e.g. a toggle). */
  keepOpen?: boolean;
  /** Extra text on the right, such as "On" for a toggle. */
  detail?: string;
}

interface ActionSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: React.ReactNode;
  /** Details shown above the actions (complete, wrapped information). */
  children?: React.ReactNode;
  actions?: SheetAction[];
}

const actionRow =
  "w-full min-h-[3.25rem] px-5 md:px-8 flex items-center gap-3 text-left text-base transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-surface-hover active:bg-[var(--bg-surface-hover)]";
const actionList = "border-t border-subtle divide-y divide-subtle -mx-5 md:-mx-8";

/**
 * A bottom sheet for a row's details and its less common actions, used on
 * phones where rows stay read-only. Built on `Dialog`: Escape or a tap outside
 * closes it and focus goes back to whatever opened it.
 */
export const ActionSheet: React.FC<ActionSheetProps> = ({ open, onClose, title, subtitle, children, actions = [] }) => {
  if (!open) return null;

  const regular = actions.filter((a) => !a.destructive);
  const destructive = actions.filter((a) => a.destructive);

  const renderAction = (a: SheetAction) => {
    const Icon = a.icon;
    return (
      <li key={a.label}>
        <button
          type="button"
          disabled={a.disabled}
          onClick={() => {
            if (!a.keepOpen) onClose();
            a.onSelect();
          }}
          className={`${actionRow} ${a.destructive ? "text-negative" : "text-main"}`}
        >
          {Icon && <Icon className="w-5 h-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />}
          <span className="flex-1 min-w-0 break-words">{a.label}</span>
          {a.detail && <span className="text-sub text-sm break-words">{a.detail}</span>}
        </button>
      </li>
    );
  };

  return (
    <Dialog title={title} description={subtitle} onClose={onClose} size="sm">
      {children && <div className="pb-4">{children}</div>}
      {regular.length > 0 && <ul className={actionList}>{regular.map(renderAction)}</ul>}
      {destructive.length > 0 && <ul className={`mt-2 ${actionList}`}>{destructive.map(renderAction)}</ul>}
    </Dialog>
  );
};

/** A label/value grid for complete details inside a sheet or phone card. */
export const DetailList: React.FC<{ items: Array<[React.ReactNode, React.ReactNode] | null | false> }> = ({ items }) => (
  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-base">
    {items.filter(Boolean).map((item, i) => {
      const [label, value] = item as [React.ReactNode, React.ReactNode];
      return (
        <React.Fragment key={i}>
          <dt className="text-sub">{label}</dt>
          <dd className="text-main text-right break-words min-w-0">{value}</dd>
        </React.Fragment>
      );
    })}
  </dl>
);
