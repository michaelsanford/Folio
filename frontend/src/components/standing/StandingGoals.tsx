import React from "react";
import { ArrowRight } from "lucide-react";
import { api } from "../../services/api";
import { useCanEdit } from "../../hooks/useSession";
import type { DashboardAnalyticsResponse, Goal, GoalType } from "../../types";
import { formatDate, formatMoney, formatNumber, formatPercent, todayIsoDate } from "../../utils/format";
import { requestNewGoal } from "../../utils/newGoal";
import { secondaryButton } from "../common/ui";
import { goalPace } from "./goalPace";
import { subTitle, textButton } from "./styles";
import { useFresh } from "./useFresh";
import type { Navigate } from "../../utils/route";

const SHOWN = 4;

const STARTERS: ReadonlyArray<{ type: GoalType; title: string; text: string }> = [
  { type: "NET_WORTH", title: "Net worth", text: "Pick a total to reach. It follows all your accounts by itself." },
  { type: "EMERGENCY_FUND", title: "Emergency fund", text: "Work out how much a few months of spending comes to." },
  { type: "SAVINGS", title: "Savings", text: "Put money aside for something, such as a trip or a car." },
];

const wholeMoney = (value: number) => formatMoney(value, { cents: false });

const monthsText = (months: number) => `${formatNumber(months, 1)} ${months === 1 ? "month" : "months"}`;

/** What to do each month, or why there is nothing to say. */
function paceText(goal: Goal): string | null {
  const pace = goalPace(goal, todayIsoDate());
  switch (pace.state) {
    case "reached":
      return "Reached";
    case "date-passed":
      return "The target date has passed";
    case "no-date":
      return "No target date set";
    case "unknown":
      return `No exchange rate for ${goal.unconverted_currency} yet, so ${goal.type === "NET_WORTH" ? "accounts in it aren't" : "the linked balance isn't"} counted`;
    case "on-the-way": {
      const amount = wholeMoney(Math.ceil(pace.perMonth));
      if (goal.type === "NET_WORTH") return `Needs to grow by ${amount} a month`;
      if (goal.type === "DEBT_PAYOFF") return `Pay off ${amount} a month to get there`;
      if (goal.tracks_contributions) return `Contribute ${amount} a month to get there`;
      return `Save ${amount} a month to get there`;
    }
  }
}

/** How long the emergency fund would last. */
function coverText(goal: Goal, cashMonths: number | null): string | null {
  if (goal.type !== "EMERGENCY_FUND") return null;
  if (cashMonths !== null) return `Your cash covers about ${monthsText(cashMonths)} of spending`;
  // The goal was sized as so many months of spending, so its progress is a share of them.
  if (goal.emergency_fund_months && goal.target_amount > 0 && !goal.unconverted_currency) {
    const covered = Math.max(0, (goal.effective_current_amount / goal.target_amount) * goal.emergency_fund_months);
    return `Covers about ${monthsText(Math.round(covered * 10) / 10)} of the spending it's meant for`;
  }
  return null;
}

const GoalItem: React.FC<{ goal: Goal; cashMonths: number | null }> = ({ goal, cashMonths }) => {
  const progress = Math.min(100, Math.max(0, goal.progress_percentage || 0));
  const details = [
    goal.tracks_contributions ? `Contributed in ${goal.tracked_year}` : null,
    goal.target_date ? `Target ${formatDate(goal.target_date)}` : null,
    paceText(goal),
    coverText(goal, cashMonths),
  ].filter(Boolean);
  return (
    <li className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="min-w-0 text-base font-semibold text-main break-words">{goal.name}</span>
        <span className="text-base md:text-sm text-main">
          {wholeMoney(goal.effective_current_amount ?? 0)}{" "}
          <span className="text-sub">of {wholeMoney(goal.target_amount)}</span>
        </span>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <div
          role="progressbar"
          aria-label={`${goal.name} progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          className="flex-1 min-w-0 h-2 rounded-full bg-surface-subtle overflow-hidden"
        >
          <div
            className="h-full rounded-full bg-accent-main transition-[width] duration-500 motion-reduce:transition-none"
            style={{ width: `${progress}%` }}
          />
        </div>
        <span aria-hidden="true" className="text-sm tabular-nums text-sub">
          {formatPercent(progress, { digits: 0 })}
        </span>
      </div>
      <p className="mt-2 text-sm text-sub break-words">{details.join(" · ")}</p>
    </li>
  );
};

/** The household's goals and what each needs, or three to start from. */
export const StandingGoals: React.FC<{
  analytics: DashboardAnalyticsResponse;
  cashMonths: number | null;
  onNavigate: Navigate;
}> = ({ analytics, cashMonths, onNavigate }) => {
  const canEdit = useCanEdit();
  const { data: goals, error, retry } = useFresh(() => api.goals.getGoals(), "goals", analytics);

  const start = (type: GoalType) => {
    requestNewGoal(type);
    onNavigate("goals");
  };

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 mb-4">
        <h3 className={subTitle}>Your goals</h3>
        {goals && goals.length > 0 && (
          <button type="button" onClick={() => onNavigate("goals")} className={textButton}>
            {goals.length > SHOWN ? `See all ${goals.length} goals` : "Open goals"}
            <ArrowRight className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
      </div>
      {error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-base md:text-sm text-main">
          <span className="min-w-0 break-words">Couldn't load your goals. {error}</span>
          <button type="button" onClick={retry} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}
      {!goals ? (
        !error && (
          <p role="status" className="min-h-32 text-base text-sub">
            Loading your goals…
          </p>
        )
      ) : goals.length > 0 ? (
        <ul className="grid grid-cols-1 lg:grid-cols-2 gap-x-16 gap-y-8">
          {goals.slice(0, SHOWN).map((g) => (
            <GoalItem key={g.id} goal={g} cashMonths={cashMonths} />
          ))}
        </ul>
      ) : !canEdit ? (
        <p className="text-base text-sub">No goals yet.</p>
      ) : (
        <>
          <p className="mb-4 text-base md:text-sm text-sub">No goals yet. Here are three to start from.</p>
          <ul className="grid grid-cols-1 md:grid-cols-3 gap-x-10 gap-y-6">
            {STARTERS.map((s) => (
              <li key={s.type} className="min-w-0">
                <button type="button" onClick={() => start(s.type)} className={textButton}>
                  {s.title}
                  <ArrowRight className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                </button>
                <p className="md:mt-1 text-base md:text-sm text-sub break-words">{s.text}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
};
