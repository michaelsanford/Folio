import React from "react";
import { FilterChips } from "../common/FilterChips";
import type { Account, FxRates } from "../../types";
import { updateAboutMe, useAboutMe } from "../../utils/aboutMe";
import { section, sectionHeader, sectionTitle } from "../common/ui";
import { AccountsList } from "./AccountsList";
import { AccountsPicture } from "./AccountsPicture";
import type { Navigate } from "../../utils/route";

interface AccountsSectionProps {
  accounts: Account[];
  hiddenAccountIds: readonly string[];
  fxRates?: FxRates;
  onNavigate: Navigate;
}

const VIEWS = [
  { id: "chart", label: "Chart" },
  { id: "list", label: "List" },
];

/** The household's accounts, as a picture or as a list; the choice is kept in the profile. */
export const AccountsSection: React.FC<AccountsSectionProps> = ({ accounts, hiddenAccountIds, fxRates, onNavigate }) => {
  const view = useAboutMe().dashboard_accounts_view ?? "chart";
  return (
    <section className={section} aria-labelledby="dashboard-accounts">
      <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 ${sectionHeader}`}>
        <h2 id="dashboard-accounts" className={sectionTitle}>
          Accounts
        </h2>
        <div className="flex flex-wrap items-center gap-x-4">
          <FilterChips
            label="Show accounts as"
            options={VIEWS}
            value={view}
            onChange={(id) => updateAboutMe({ dashboard_accounts_view: id === "list" ? "list" : "chart" })}
          />
          <button
            type="button"
            onClick={() => onNavigate("accounts")}
            className="min-h-11 md:min-h-0 px-2 -mr-2 text-base md:text-sm font-semibold text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
          >
            View all
          </button>
        </div>
      </div>
      {view === "list" ? (
        <AccountsList accounts={accounts} hiddenAccountIds={hiddenAccountIds} />
      ) : (
        <AccountsPicture accounts={accounts} hiddenAccountIds={hiddenAccountIds} fxRates={fxRates} />
      )}
    </section>
  );
};
