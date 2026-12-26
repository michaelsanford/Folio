import React from "react";
import { AccountIcon } from "../common/AccountIcon";
import { Money } from "../common/Money";
import { CreditUsage } from "../accounts/CreditUsage";
import { isAssetAccount } from "../../constants/canadianAccountTypes";
import type { Account } from "../../types";
import { scrollList, wrapOnPhone } from "../common/ui";

interface AccountsListProps {
  accounts: Account[];
  hiddenAccountIds: readonly string[];
}

/** Every account with its balance; the ones the filter leaves out are faded. */
export const AccountsList: React.FC<AccountsListProps> = ({ accounts, hiddenAccountIds }) => {
  const hidden = new Set(hiddenAccountIds);
  return (
    <ul className={`money-stack border-y border-subtle divide-y divide-[var(--border-subtle)] md:max-h-96 md:overflow-y-auto ${scrollList}`}>
      {accounts.map((acc) => {
        const isLiability = !isAssetAccount(acc.type);
        const isHidden = hidden.has(acc.id);
        // A liability below zero is money the lender owes back, not debt.
        const inCredit = isLiability && acc.current_balance < 0;
        return (
          <li
            key={acc.id}
            className={`flex items-center justify-between gap-4 min-h-16 py-3 text-main transition-opacity ${
              isHidden ? "opacity-50" : ""
            }`}
            title={isHidden ? "Not counted on the dashboard" : undefined}
          >
            <div className="flex items-center gap-3 min-w-0">
              <AccountIcon type={acc.type} icon={acc.icon} color={acc.color} size="md" />
              <div className="min-w-0">
                <div className={`text-base text-main ${wrapOnPhone}`}>{acc.name}</div>
                {(isLiability || acc.institution || acc.account_number_mask) && (
                  <div className={`text-sm text-sub ${wrapOnPhone}`}>
                    {[
                      isLiability ? (inCredit ? "In credit" : "Debt") : "",
                      [acc.institution, acc.account_number_mask ? `··${acc.account_number_mask}` : ""]
                        .filter(Boolean)
                        .join(" "),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                )}
                {(acc.interest_rate || acc.credit_limit) ? (
                  <div className="text-sm text-sub flex flex-wrap items-center gap-x-1.5">
                    {acc.interest_rate ? <span>{acc.interest_rate}% APR</span> : null}
                    {acc.interest_rate && acc.credit_limit ? <span aria-hidden="true">·</span> : null}
                    {acc.credit_limit ? (
                      <CreditUsage compact balance={acc.current_balance} limit={acc.credit_limit} currency={acc.currency} />
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
            <Money
              value={isLiability ? Math.abs(acc.current_balance) : acc.current_balance}
              tone={isLiability ? "plain" : "auto"}
              currency={acc.currency}
              className="text-base text-right shrink-0"
            />
          </li>
        );
      })}
    </ul>
  );
};
