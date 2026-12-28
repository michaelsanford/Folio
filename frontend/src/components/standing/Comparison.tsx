import React from "react";
import { useCanEdit } from "../../hooks/useSession";
import type { AboutMe } from "../../utils/aboutMe";
import { ageGroupFor } from "../../utils/aboutMe";
import { AGE_GROUP_PHRASES } from "../../constants/comparison";
import type { ComparisonResponse } from "../../types";
import { formatMoney, joinNaturally } from "../../utils/format";
import { ComparisonRows } from "./ComparisonRows";
import { Measures } from "./Measures";
import { SourceLink } from "./SourceLink";
import { textButton } from "./styles";
import type { Navigate } from "../../utils/route";

/** The notice Statistics Canada's Open Licence asks for, naming every source used. */
function licenceText({ source, debt_share, saving_rate }: ComparisonResponse): string {
  const used = new Set([source, debt_share.source, saving_rate.source].map((s) => `${s.name}, ${s.period}`));
  return `Adapted from ${[...used].join("; ")}. This does not constitute an endorsement by Statistics Canada of this product.`;
}

/** What the survey counts that Folio doesn't hold for this household. */
function untrackedText(untracked: ComparisonResponse["untracked"]): string | null {
  const vehicle = untracked.includes("vehicle");
  const loan = untracked.includes("vehicle_loan");
  if (!vehicle && !loan) return null;
  const what = vehicle && loan ? "a vehicle and a loan on it" : vehicle ? "a vehicle" : "a vehicle loan";
  const them = vehicle && loan ? "both" : "it";
  return `You seem to have ${what} that Folio doesn't hold. The survey counts ${them}, so adding ${them} makes this fairer.`;
}

/** The next age group's typical net worth: a heads-up in the year before it applies, a passing mention otherwise. */
const NextGroup: React.FC<{ comparison: ComparisonResponse; birthYear: number }> = ({ comparison, birthYear }) => {
  const { next_age_group: next, next_typical_net_worth: typical } = comparison;
  if (!next || typical === null) return null;
  const nextYear = new Date().getFullYear() + 1;
  const amount = formatMoney(typical, { cents: false });
  const who = `${comparison.family_type === "person" ? "people on their own" : "families"} ${AGE_GROUP_PHRASES[next]}`;
  const changes = ageGroupFor(birthYear, nextYear) === next;
  return changes ? (
    <p className="rounded-lg bg-accent-subtle px-4 py-3 text-base text-main break-words">
      <strong className="font-semibold">Your group changes in {nextYear}.</strong> You turn {nextYear - birthYear}, so
      Folio will compare you with {who}. Their typical net worth is {amount}.
    </p>
  ) : (
    <p className="text-sm text-sub break-words">
      For {who}, the next group, the typical net worth is {amount}.
    </p>
  );
};

/** The household's figures next to typical ones, with what makes the two differ. */
export const Comparison: React.FC<{
  comparison: ComparisonResponse;
  about: AboutMe & { birth_year: number };
  onNavigate: Navigate;
}> = ({ comparison, about, onNavigate }) => {
  const canEdit = useCanEdit();
  const missing = untrackedText(comparison.untracked);
  const unconverted = comparison.unconverted_currencies;
  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-col gap-6">
        <ComparisonRows rows={comparison.rows} pensionNotCounted={about.pension_not_counted === true} />
        <NextGroup comparison={comparison} birthYear={about.birth_year} />
        <div className="flex flex-col gap-2 text-sm text-sub">
          <p className="break-words">
            Yours are today's figures. Typical ones are {comparison.source.period} medians, in {comparison.source.period}{" "}
            dollars, among families that have one. <SourceLink source={comparison.source} />
          </p>
          {missing && (
            <div>
              <p className="break-words">{missing}</p>
              {canEdit && (
                <button type="button" onClick={() => onNavigate("accounts")} className={textButton}>
                  Add an account
                </button>
              )}
            </div>
          )}
          {comparison.partial && (
            <p className="break-words">
              You see some accounts only as totals. Your net worth includes them, but the rows under it don't.
            </p>
          )}
          {unconverted.length > 0 && (
            <p className="break-words">
              Not included: amounts in {joinNaturally(unconverted)} (no exchange rate yet).
            </p>
          )}
        </div>
      </div>
      <div>
        <Measures comparison={comparison} />
        <p className="mt-6 text-sm text-sub break-words">{licenceText(comparison)}</p>
      </div>
    </div>
  );
};
