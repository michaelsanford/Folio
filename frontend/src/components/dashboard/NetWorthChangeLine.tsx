import React, { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Money } from "../common/Money";
import { getDateLocale } from "../../utils/format";
import type { Account, NetWorthChange } from "../../types";

interface NetWorthChangeLineProps {
  change: NetWorthChange;
  accounts: Account[];
  /** Another month's figures are on the page, so name the month this is since. */
  elsewhere?: boolean;
}

/**
 * How net worth moved since last month's end. An account whose balance then is
 * unknown isn't in the figure, or all of it would read as a gain: the line
 * says how many are left out, and pressing that names them.
 */
export const NetWorthChangeLine: React.FC<NetWorthChangeLineProps> = ({ change, accounts, elsewhere = false }) => {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const count = change.left_out_account_ids.length;
  const now = new Date();
  const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString(getDateLocale(), {
    month: "long",
  });

  return (
    <div className="mt-2 text-sm text-sub sm:max-w-60">
      <Money value={change.amount} signed cents={false} />{" "}
      {elsewhere ? `since the end of ${lastMonth}` : "vs last month"}
      {count > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((o) => !o)}
            className="min-h-11 md:min-h-8 flex items-center gap-1 text-left text-sub hover:text-main transition-colors cursor-pointer"
          >
            <span>
              Not counting {count} {count === 1 ? "account" : "accounts"} with no balance for {lastMonth}
            </span>
            <ChevronDown
              size={14}
              strokeWidth={1.75}
              aria-hidden="true"
              className={`shrink-0 motion-safe:transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
          <ul id={listId} hidden={!open} className="mt-1 pb-2 pl-3 space-y-1">
            {change.left_out_account_ids.map((id) => (
              <li key={id} className="break-words">
                {accounts.find((a) => a.id === id)?.name ?? "Another account"}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};
