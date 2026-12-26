import React, { useState, useEffect, useId, useRef, useCallback } from "react";
import {
  Plus,
  Trash2,
  Edit2,
  Calculator,
  Calendar,
  Check,
  CheckCircle2,
  ArrowRight,
  MoreHorizontal,
} from "lucide-react";
import type {
  Goal,
  GoalType,
  Account,
  Category,
  HouseholdMember,
  CraSummaryResponse,
  EmergencyFundCalcResponse,
} from "../../types";
import { api, errorMessage } from "../../services/api";
import { CRA_URLS } from "../../constants/canadianAccountTypes";
import { InfoTip } from "../common/InfoTip";
import { Money } from "../common/Money";
import { Figures } from "../common/Figures";
import { NumberField } from "../common/NumberField";
import { formatDate, formatMoney, formatPercent, joinNaturally } from "../../utils/format";
import { useCanEdit } from "../../hooks/useSession";
import { getSession } from "../../utils/session";
import { takeNewGoal } from "../../utils/newGoal";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { ActionSheet } from "../common/ActionSheet";
import { CategoryChip, type CategoryStyleLike } from "../common/CategoryChip";
import { MemberName } from "../common/MemberName";
import { Dialog } from "../common/Dialog";
import { Picker, type PickerOption } from "../common/Picker";
import {
  chipTab,
  dangerIconButton,
  hairline,
  iconButton,
  inputClass,
  labelText,
  loneText,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  sectionHeader,
  sectionSub,
  sectionTitle,
  segmentButton,
  segmentTrack,
} from "../common/ui";

interface GoalsViewProps {
  accounts: Account[];
  categories: Category[];
  householdMembers: HouseholdMember[];
  onDataModified?: () => void;
}

const GOAL_TYPE_META: Record<GoalType, { label: string; color: string; description: string }> = {
  SAVINGS: {
    label: "General savings",
    color: "#3B82F6",
    description: "General goal (e.g. down payment, car, vacation, large purchase)",
  },
  EMERGENCY_FUND: {
    label: "Emergency fund",
    color: "#10B981",
    description: "Liquid safety buffer (typically 3–6 months of essential living expenses)",
  },
  TFSA_ANNUAL: {
    label: "TFSA contribution",
    color: "#8B5CF6",
    description: "Tax-Free Savings Account annual contribution room",
  },
  FHSA_ANNUAL: {
    label: "FHSA contribution",
    color: "#EC4899",
    description: "First Home Savings Account annual room and lifetime ceiling",
  },
  HBP_REPAYMENT: {
    label: "Home Buyers' Plan",
    color: "#F59E0B",
    description: "Annual RRSP Home Buyers' Plan repayment schedule (1/15th per year)",
  },
  DEBT_PAYOFF: {
    label: "Debt payoff",
    color: "#EF4444",
    description: "Targeted liability acceleration (loan, line of credit, or mortgage prepay)",
  },
  NET_WORTH: {
    label: "Net worth",
    color: "#0891B2",
    description: "Everything the household owns, less everything it owes, worked out from all its accounts",
  },
};

const btnPrimary = primaryButton;
const btnSecondary = secondaryButton;
const inputCls = inputClass;
const labelCls = `block ${labelText} mb-1`;
const segment = segmentButton;

interface CraRoomCardProps {
  title: string;
  tag: string;
  infoLabel: string;
  infoDescription: string;
  infoUrl: string;
  infoLinkLabel: string;
  contributed: number;
  limit: number;
  remainingRaw: number | undefined;
  /** More than this year's amount went in: someone should check their room. */
  exceeded: boolean;
  /** Over whatever room was carried forward, so a real excess. */
  certain: boolean;
  warning: string;
  warningLabel: string;
  warningUrl: string;
  warningLinkLabel: string;
  footnote: string;
  /** Left out for people who can only look. */
  onTrack?: () => void;
}

/** One CRA statutory room section (TFSA or FHSA). */
const CraRoomCard: React.FC<CraRoomCardProps> = ({
  title,
  tag,
  infoLabel,
  infoDescription,
  infoUrl,
  infoLinkLabel,
  contributed,
  limit,
  remainingRaw,
  exceeded,
  certain,
  warning,
  warningLabel,
  warningUrl,
  warningLinkLabel,
  footnote,
  onTrack,
}) => {
  const isOver = (remainingRaw ?? limit) < 0;
  const remainingAbs = Math.abs(remainingRaw ?? limit);

  return (
    <section className={`${section} flex flex-col justify-between`}>
      <div>
        <div className={sectionHeader}>
          <div className="flex items-center gap-1.5">
            <h2 className={sectionTitle}>{title}</h2>
            <InfoTip
              label={infoLabel}
              title={title}
              description={infoDescription}
              href={infoUrl}
              linkLabel={infoLinkLabel}
            />
          </div>
          <p className={sectionSub}>{tag}</p>
        </div>

        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-2">
          <div className="font-display text-2xl md:text-3xl font-medium leading-tight text-main break-words min-w-0">
            <Money value={contributed ?? 0} />
            <span className="ml-2 font-sans text-sm text-sub">
              of <Money value={limit} cents={false} /> this year
            </span>
          </div>
          <span className={`inline-flex items-center gap-1 text-sm ${certain ? "text-negative" : isOver ? "text-warning" : "text-sub"}`}>
            <span>
              <Money value={remainingAbs} cents={false} tone={certain ? "neg" : isOver ? "warn" : "auto"} />{" "}
              {isOver ? "over this year's amount" : "remaining"}
            </span>
            {exceeded && (
              <InfoTip
                tone={certain ? "negative" : "subtle"}
                label={warningLabel}
                title={certain ? "Over the limit" : "Check your room"}
                description={warning}
                href={warningUrl}
                linkLabel={warningLinkLabel}
              />
            )}
          </span>
        </div>

        <div className="mt-4 w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
          <div
            className={`h-full rounded-full transition-[width] duration-500 ${
              certain ? "bg-negative" : exceeded ? "bg-warning" : ""
            }`}
            style={{
              width: `${limit > 0 ? Math.min(100, (contributed / limit) * 100) : 0}%`,
              backgroundColor: exceeded ? undefined : "var(--text-secondary)",
            }}
          />
        </div>
      </div>

      <div className={`mt-5 pt-3 ${hairline} flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm text-sub`}>
        <span>{footnote}</span>
        {onTrack && (
          <button
            type="button"
            onClick={onTrack}
            className="min-h-11 md:min-h-0 inline-flex items-center gap-1 text-base md:text-sm font-semibold text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
          >
            Track as a goal <ArrowRight className="w-4 h-4" strokeWidth={1.5} />
          </button>
        )}
      </div>
    </section>
  );
};

export const GoalsView: React.FC<GoalsViewProps> = ({
  accounts,
  categories,
  householdMembers,
  onDataModified,
}) => {
  const canEdit = useCanEdit();
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  /** A breakdown row's category as a chip: its stored colour and icon, or Uncategorized. */
  const breakdownCategory = (row: { category_id: string; category_name: string }): CategoryStyleLike | null =>
    row.category_id === "uncategorized" ? null : categoryById.get(row.category_id) ?? { name: row.category_name };
  const memberOptions: PickerOption[] = householdMembers.map((m) => ({
    value: m.id,
    member: { id: m.id, name: m.name, color: m.color },
  }));
  const [goals, setGoals] = useState<Goal[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<string>("ALL");
  const [isLoading, setIsLoading] = useState(true);
  // Until goals and CRA room have both answered once, one loading state holds
  // the page so the room cards and tabs don't push in afterwards.
  const [ready, setReady] = useState(false);
  const isPhone = useIsPhone();
  const [sheetGoal, setSheetGoal] = useState<Goal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcSaving, setCalcSaving] = useState(false);
  const [calcSaveError, setCalcSaveError] = useState<string | null>(null);

  // CRA Statutory Room
  const [craSummary, setCraSummary] = useState<CraSummaryResponse | null>(null);


  // Emergency Fund Calculator State
  const [showCalcModal, setShowCalcModal] = useState(false);
  const [calcMonths, setCalcMonths] = useState<number>(3);
  const [calcLookback, setCalcLookback] = useState<number>(6);
  const [excludedCatIds, setExcludedCatIds] = useState<string[]>([]);
  const [calcData, setCalcData] = useState<EmergencyFundCalcResponse | null>(null);


  // Goal Form Modal
  const [isGoalModalOpen, setIsGoalModalOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<Goal | null>(null);
  const [goalForm, setGoalForm] = useState<{
    name: string;
    type: GoalType;
    target_amount: number | null;
    current_amount: number | null;
    target_date: string;
    linked_account_id: string;
    owner_member_id: string;
    notes: string;
  }>({
    name: "",
    type: "SAVINGS",
    target_amount: 5000,
    current_amount: null,
    target_date: "",
    linked_account_id: "",
    owner_member_id: "",
    notes: "",
  });

  // Only the newest request of each kind may fill the page, so a slow reply for
  // the person or type chosen before is dropped.
  const latestGoals = useRef(0);
  const latestCra = useRef(0);
  const loadGoals = useCallback(async () => {
    const requestId = ++latestGoals.current;
    setIsLoading(true);
    try {
      const memberParam = selectedMemberId === "ALL" ? undefined : selectedMemberId || undefined;
      const typeParam = typeFilter === "ALL" ? undefined : typeFilter || undefined;
      const data = await api.goals.getGoals(typeParam, memberParam);
      if (requestId !== latestGoals.current) return;
      setGoals(data);
      setError(null);
    } catch (err) {
      if (requestId !== latestGoals.current) return;
      setGoals([]);
      setError(errorMessage(err));
    } finally {
      if (requestId === latestGoals.current) setIsLoading(false);
    }
  }, [selectedMemberId, typeFilter]);

  const loadCraLimits = useCallback(async () => {
    const requestId = ++latestCra.current;
    try {
      const memberParam = selectedMemberId === "ALL" ? undefined : selectedMemberId || undefined;
      const summary = await api.goals.getCraLimits(memberParam);
      if (requestId === latestCra.current) setCraSummary(summary);
    } catch (err) {
      console.error("CRA limits error:", err);
    }
  }, [selectedMemberId]);

  // Another person: never show the last one's room under their name.
  useEffect(() => setCraSummary(null), [selectedMemberId]);

  useEffect(() => {
    void Promise.allSettled([loadGoals(), loadCraLimits()]).then(() => setReady(true));
  }, [loadGoals, loadCraLimits]);

  useEffect(() => {
    const previous = document.title;
    document.title = "Goals · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const retry = () => {
    void Promise.allSettled([loadGoals(), loadCraLimits()]);
  };

  // Emergency fund calculation. Each change (months, lookback, one category
  // toggled) makes exactly one request, called from its handler only; a reply
  // that arrives after a newer request was sent is dropped.
  const calcRequest = useRef(0);
  const fetchEmergencyCalc = async (months: number, lookback: number, excluded: string[]) => {
    const id = ++calcRequest.current;
    setCalcError(null);
    try {
      const res = await api.goals.getEmergencyFundCalc(months, lookback, excluded);
      if (id !== calcRequest.current) return;
      setCalcData(res);
      // If excluded wasn't initialized yet, use the response's excluded IDs
      if (excluded.length === 0 && res.excluded_category_ids?.length > 0) {
        setExcludedCatIds(res.excluded_category_ids);
      }
    } catch (err) {
      if (id !== calcRequest.current) return;
      setCalcError(errorMessage(err));
    }
  };

  const handleOpenCalculator = () => {
    setCalcSaveError(null);
    setShowCalcModal(true);
    void fetchEmergencyCalc(calcMonths, calcLookback, excludedCatIds);
  };

  const handleToggleCategoryExclusion = (catId: string) => {
    const next = excludedCatIds.includes(catId)
      ? excludedCatIds.filter((id) => id !== catId)
      : [...excludedCatIds, catId];
    setExcludedCatIds(next);
    void fetchEmergencyCalc(calcMonths, calcLookback, next);
  };

  const handleMonthsChange = (m: number) => {
    setCalcMonths(m);
    void fetchEmergencyCalc(m, calcLookback, excludedCatIds);
  };

  const handleLookbackChange = (lb: number) => {
    setCalcLookback(lb);
    void fetchEmergencyCalc(calcMonths, lb, excludedCatIds);
  };

  const handleSaveCalcAsGoal = async () => {
    if (!calcData || calcSaving) return;
    setCalcSaving(true);
    setCalcSaveError(null);
    try {
      // Find liquid savings account to link if possible
      const liquidAcc = accounts.find((a) => a.type === "HISA" || a.type === "SAVINGS");
      await api.goals.createGoal({
        name: `${calcMonths}-Month Emergency Fund`,
        type: "EMERGENCY_FUND",
        target_amount: calcData.suggested_target_amount,
        current_amount: liquidAcc ? liquidAcc.current_balance : 0,
        emergency_fund_months: calcMonths,
        excluded_category_ids: excludedCatIds,
        linked_account_id: liquidAcc?.id || undefined,
        owner_member_id: selectedMemberId !== "ALL" ? selectedMemberId : undefined,
        notes: `Auto-calculated from ${calcLookback} months of average monthly expenses (${formatMoney(calcData.monthly_average_included_expense)} a month).`,
      });
      setShowCalcModal(false);
      void loadGoals();
      if (onDataModified) onDataModified();
    } catch (err) {
      setCalcSaveError(`Couldn't save the emergency fund goal. ${errorMessage(err)}`);
    } finally {
      setCalcSaving(false);
    }
  };

  const handleOpenCreateGoal = (presetType: GoalType = "SAVINGS") => {
    setEditingGoal(null);
    setSaveError(null);
    // The statutory limits come from the server (the CRA room cards' figures).
    let defaultTarget: number | null = 5000;
    // Nobody's net worth goal is a round $5,000: ask.
    if (presetType === "NET_WORTH") defaultTarget = null;
    if (presetType === "TFSA_ANNUAL" && craSummary) defaultTarget = craSummary.tfsa_annual_limit;
    if (presetType === "FHSA_ANNUAL" && craSummary) defaultTarget = craSummary.fhsa_annual_limit;

    setGoalForm({
      name: "",
      type: presetType,
      target_amount: defaultTarget,
      current_amount: null,
      target_date: "",
      linked_account_id: "",
      // The household's net worth is nobody's in particular.
      owner_member_id:
        presetType === "NET_WORTH"
          ? ""
          : selectedMemberId !== "ALL"
            ? selectedMemberId
            : getSession().me?.member_id ?? "",
      notes: "",
    });
    setIsGoalModalOpen(true);
  };

  // The dashboard can ask for a new goal of some type; an emergency fund starts
  // from the calculator, which works out its target.
  useEffect(() => {
    const asked = takeNewGoal();
    if (asked === "EMERGENCY_FUND") handleOpenCalculator();
    else if (asked) handleOpenCreateGoal(asked);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  const handleOpenEditGoal = (g: Goal) => {
    setEditingGoal(g);
    setSaveError(null);
    setGoalForm({
      name: g.name,
      type: g.type,
      target_amount: g.target_amount,
      current_amount: g.current_amount,
      target_date: g.target_date || "",
      linked_account_id: g.linked_account_id || "",
      owner_member_id: g.owner_member_id || "",
      notes: g.notes || "",
    });
    setIsGoalModalOpen(true);
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalForm.name.trim() || saving) return;
    setSaving(true);
    setSaveError(null);

    // A cleared field must be sent as null when editing, or the old value stays.
    const blank = editingGoal ? null : undefined;
    // It follows the real total: no account or amount of its own.
    const followsTotal = goalForm.type === "NET_WORTH";
    const body = {
      name: goalForm.name.trim(),
      type: goalForm.type,
      target_amount: goalForm.target_amount ?? 0,
      current_amount: followsTotal ? 0 : goalForm.current_amount ?? 0,
      target_date: goalForm.target_date || blank,
      linked_account_id: (!followsTotal && goalForm.linked_account_id) || blank,
      owner_member_id: goalForm.owner_member_id || blank,
      notes: goalForm.notes.trim() || blank,
    };
    try {
      if (editingGoal) await api.goals.updateGoal(editingGoal.id, body);
      else await api.goals.createGoal(body);
      setIsGoalModalOpen(false);
      void loadGoals();
      if (onDataModified) onDataModified();
    } catch (err) {
      setSaveError(`Couldn't save the goal. ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const askDeleteGoal = (id: string, name: string) => {
    setSheetGoal(null);
    setDeleteError(null);
    setDeleteTarget({ id, name });
  };

  const handleDeleteGoal = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.goals.deleteGoal(deleteTarget.id);
      setDeleteTarget(null);
      void loadGoals();
      if (onDataModified) onDataModified();
    } catch (err) {
      setDeleteError(`Couldn't delete the ${deleteTarget.name} goal. ${errorMessage(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const formIsDebt = goalForm.type === "DEBT_PAYOFF";

  /** Whether anyone put in more than this year's amount, and whether that is surely an excess. */
  const roomFor = (accountType: string, contributed: number, limit: number) => {
    const people = craSummary?.limits?.filter((l) => l.account_type === accountType);
    if (!people?.length) return { exceeded: contributed > limit, certain: false };
    const certain = people.some((l) => l.is_over_limit);
    return { exceeded: certain || people.some((l) => l.exceeds_annual_amount), certain };
  };
  const tfsaRoom = roomFor("TFSA", craSummary?.tfsa_contributed ?? 0, craSummary?.tfsa_annual_limit ?? 0);
  const fhsaRoom = roomFor("FHSA", craSummary?.fhsa_contributed ?? 0, craSummary?.fhsa_annual_limit ?? 0);

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      {/* Header and actions */}
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Goals</h1>
            <span className="text-sm text-sub">Canadian edition</span>
          </div>
          <p className="mt-1 text-sm text-sub">
            Savings envelopes, CRA TFSA and FHSA annual room, and emergency buffers
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2">
          <div className="flex items-center gap-2 text-sm text-sub min-w-0">
            <span aria-hidden="true">Household</span>
            <Picker
              variant="inline"
              ariaLabel="Household"
              value={selectedMemberId}
              onChange={setSelectedMemberId}
              options={[{ value: "ALL", label: "Entire household" }, ...memberOptions]}
              className="text-main"
            />
          </div>

          <button type="button" onClick={handleOpenCalculator} className={btnSecondary}>
            <Calculator className="w-4 h-4 text-sub" strokeWidth={1.5} />
            <span>Emergency fund calculator</span>
          </button>

          {canEdit && (
          <button type="button" onClick={() => handleOpenCreateGoal("SAVINGS")} className={btnPrimary}>
            <Plus className="w-4 h-4" strokeWidth={1.5} />
            <span>New goal</span>
          </button>
          )}
        </div>
      </header>

      {!ready ? (
        <div role="status" aria-busy="true" className={`min-h-[60vh] flex items-center justify-center gap-3 ${loneText}`}>
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)]"></div>
          Loading goals…
        </div>
      ) : (
      <>
      {/* CRA statutory room */}
      {craSummary && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-12 lg:gap-16">
          <CraRoomCard
            title={`TFSA contribution room (${craSummary.tax_year})`}
            tag="Statutory individual room"
            infoLabel="TFSA CRA contribution room rules"
            infoDescription="Statutory individual room indexed to inflation. Unused room carries forward indefinitely; withdrawals are re-added on January 1 of the following year."
            infoUrl={CRA_URLS.tfsaContributing}
            infoLinkLabel="CRA TFSA contribution rules (Canada.ca)"
            contributed={craSummary.tfsa_contributed}
            limit={craSummary.tfsa_total_limit ?? craSummary.tfsa_annual_limit}
            remainingRaw={craSummary.tfsa_remaining_room}
            exceeded={tfsaRoom.exceeded}
            certain={tfsaRoom.certain}
            warning={`More than this year's ${formatMoney(craSummary.tfsa_annual_limit, { cents: false })} went in. That is fine if unused room from earlier years, or withdrawals made last year, cover it. Folio doesn't know that room, so check it in CRA My Account. The 1% per month penalty tax applies only to a real excess.`}
            warningLabel="Check your TFSA contribution room"
            warningUrl={CRA_URLS.tfsaOvercontribute}
            warningLinkLabel="CRA TFSA excess rules (Canada.ca)"
            footnote="Federal annual limit indexed to inflation"
            onTrack={canEdit ? () => handleOpenCreateGoal("TFSA_ANNUAL") : undefined}
          />
          <CraRoomCard
            title={`FHSA contribution room (${craSummary.tax_year})`}
            tag="Tax-deductible and tax-free"
            infoLabel="FHSA CRA contribution room rules"
            infoDescription={`Tax-deductible contributions and tax-free qualifying withdrawals, up to ${formatMoney(craSummary.fhsa_annual_limit, { cents: false })} per year (${formatMoney(craSummary.fhsa_lifetime_limit, { cents: false })} lifetime ceiling). Unused room carries forward, up to one year's limit.`}
            infoUrl={CRA_URLS.fhsaContributing}
            infoLinkLabel="CRA FHSA contribution rules (Canada.ca)"
            contributed={craSummary.fhsa_contributed}
            limit={craSummary.fhsa_total_limit ?? craSummary.fhsa_annual_limit}
            remainingRaw={craSummary.fhsa_remaining_room}
            exceeded={fhsaRoom.exceeded}
            certain={fhsaRoom.certain}
            warning={
              fhsaRoom.certain
                ? `FHSA contributions are over the most anyone can have: ${formatMoney(craSummary.fhsa_annual_limit * 2, { cents: false })} in a year, with a full year carried forward, or ${formatMoney(craSummary.fhsa_lifetime_limit, { cents: false })} in a lifetime. A 1% per month tax penalty applies to the excess.`
                : `More than this year's ${formatMoney(craSummary.fhsa_annual_limit, { cents: false })} went in. That is fine if up to one year's unused room was carried forward. Folio doesn't know that room, so check it in CRA My Account. A 1% per month tax penalty applies only to a real excess.`
            }
            warningLabel={fhsaRoom.certain ? "FHSA CRA excess contribution warning" : "Check your FHSA contribution room"}
            warningUrl={CRA_URLS.fhsaOvercontribute}
            warningLinkLabel="CRA FHSA excess rules (Canada.ca)"
            footnote={`${formatMoney(craSummary.fhsa_lifetime_limit, { cents: false })} lifetime statutory ceiling`}
            onTrack={canEdit ? () => handleOpenCreateGoal("FHSA_ANNUAL") : undefined}
          />
          {(craSummary.unconverted_currencies ?? []).length > 0 && (
            <p className="md:col-span-2 text-sm text-sub break-words">
              Not included: contributions in {joinNaturally(craSummary.unconverted_currencies ?? [])} (no exchange rate yet).
            </p>
          )}
        </div>
      )}

      {/* Goal type filter */}
      <div role="group" aria-label="Goal type" className={segmentTrack}>
        <button
          type="button"
          aria-pressed={typeFilter === "ALL"}
          onClick={() => setTypeFilter("ALL")}
          className={chipTab(typeFilter === "ALL")}
        >
          All goals <span className="tabular-nums text-sub">{goals.length}</span>
        </button>
        {(["EMERGENCY_FUND", "SAVINGS", "TFSA_ANNUAL", "FHSA_ANNUAL", "HBP_REPAYMENT", "DEBT_PAYOFF", "NET_WORTH"] as GoalType[]).map(
          (t) => {
            const count = goals.filter((g) => g.type === t).length;
            if (count === 0 && typeFilter !== t) return null;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={typeFilter === t}
                onClick={() => setTypeFilter(t)}
                className={chipTab(typeFilter === t)}
              >
                {GOAL_TYPE_META[t].label} <span className="tabular-nums text-sub">{count}</span>
              </button>
            );
          }
        )}
      </div>

      {/* Goals grid */}
      {isLoading ? (
        <div role="status" aria-busy="true" className={`flex items-center justify-center h-48 ${loneText}`}>
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3"></div>
          Loading goals…
        </div>
      ) : error ? (
        <div role="alert" className="px-4 py-12 text-center">
          <div className={sectionTitle}>Couldn't load your goals</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto break-words">{error}</p>
          <div className="mt-6">
            <button type="button" onClick={retry} className={btnSecondary}>
              Retry
            </button>
          </div>
        </div>
      ) : goals.length === 0 && (typeFilter !== "ALL" || selectedMemberId !== "ALL") ? (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>No goals match this filter</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            {typeFilter !== "ALL" ? `There are no ${GOAL_TYPE_META[typeFilter as GoalType]?.label.toLowerCase() ?? "such"} goals` : "There are no goals"}
            {selectedMemberId !== "ALL" ? " for this household member" : ""}.
          </p>
          <div className="mt-6">
            <button
              type="button"
              onClick={() => {
                setTypeFilter("ALL");
                setSelectedMemberId("ALL");
              }}
              className={btnSecondary}
            >
              Clear filters
            </button>
          </div>
        </div>
      ) : goals.length === 0 ? (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>No goals yet</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            Size an emergency fund with the 3, 6, 9 or 12-month calculator, or set up a TFSA or FHSA goal
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 mt-6">
            <button type="button" onClick={handleOpenCalculator} className={btnSecondary}>
              Calculate emergency fund
            </button>
            {canEdit && (
              <button type="button" onClick={() => handleOpenCreateGoal("SAVINGS")} className={btnPrimary}>
                Create goal
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="money-stack grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-12 gap-y-12">
          {goals.map((g) => {
            const meta = GOAL_TYPE_META[g.type] || GOAL_TYPE_META.SAVINGS;
            const progress = Math.min(100, Math.max(0, g.progress_percentage || 0));
            const isCompleted = progress >= 100;
            const owner = householdMembers.find((m) => m.id === g.owner_member_id);
            const current = g.effective_current_amount ?? g.current_amount ?? 0;
            const linked = accounts.find((a) => a.id === g.linked_account_id);
            // A debt goal counts what has been paid off, not what is saved up.
            const isDebt = g.type === "DEBT_PAYOFF";
            const isNetWorth = g.type === "NET_WORTH";

            return (
              <div key={g.id} className={`min-w-0 pt-5 ${hairline} flex flex-col justify-between`}>
                <div>
                  {/* Goal header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden="true"
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: meta.color }}
                        />
                        <h3 className="text-lg font-semibold text-main break-words min-w-0">
                          {g.name}
                        </h3>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1 text-sm text-sub">
                        <span>{meta.label}</span>
                        {owner && <MemberName member={owner} size={18} />}
                      </div>
                    </div>

                    {!canEdit ? null : isPhone ? (
                      <button
                        type="button"
                        onClick={() => setSheetGoal(g)}
                        aria-label={`${g.name}: actions`}
                        className={iconButton}
                      >
                        <MoreHorizontal className="w-5 h-5" strokeWidth={1.75} />
                      </button>
                    ) : (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleOpenEditGoal(g)}
                        className={iconButton}
                        title={`Edit the ${g.name} goal`}
                        aria-label={`Edit the ${g.name} goal`}
                      >
                        <Edit2 className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        onClick={() => askDeleteGoal(g.id, g.name)}
                        className={dangerIconButton}
                        title={`Delete the ${g.name} goal`}
                        aria-label={`Delete the ${g.name} goal`}
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                    </div>
                    )}
                  </div>

                  {/* Amounts: saved on the right, so decimals line up down each column */}
                  <div className="mt-4 flex items-end justify-between gap-3">
                    <div>
                      <div className="text-lg font-medium tabular-nums text-main">
                        {formatPercent(progress, { digits: 0 })}
                      </div>
                      {isCompleted && (
                        <div className="mt-1 text-sm text-positive inline-flex items-center gap-1">
                          <CheckCircle2 className="w-4 h-4" strokeWidth={1.5} /> Reached
                        </div>
                      )}
                    </div>
                    <div className="text-right text-main">
                      <div className="text-sm text-sub">{isDebt ? "Paid off" : isNetWorth ? "Net worth today" : "Saved"}</div>
                      <Money value={current} cents={false} className="font-display text-2xl font-medium" />
                    </div>
                  </div>

                  {/* Progress bar */}
                  <div
                    role="progressbar"
                    aria-label={`${g.name} progress`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(progress)}
                    className="w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden mt-4"
                  >
                    <div
                      className={`h-full rounded-full transition-[width] duration-500 ${
                        isCompleted ? "bg-positive" : "bg-accent-main"
                      }`}
                      style={{ width: `${progress}%` }}
                    />
                  </div>

                  {/* Target, what's left and the linked account, in the card's decimal column */}
                  <Figures
                    className="mt-4"
                    cents={false}
                    items={[
                      { label: isDebt ? "Debt to clear" : "Target", value: g.target_amount ?? 0 },
                      ...(isCompleted
                        ? []
                        : [{ label: isDebt ? "Left to pay" : isNetWorth ? "Left to go" : "Left to save", value: Math.max(0, (g.target_amount ?? 0) - current) }]),
                      ...(linked
                        ? [
                            {
                              label: `Linked account: ${linked.name}`,
                              value: linked.current_balance,
                              currency: linked.currency,
                            },
                          ]
                        : []),
                    ]}
                  />

                  {/* Target date and notes */}
                  <div className="mt-4 flex flex-col gap-1 text-sm text-sub">
                    {isNetWorth ? (
                      <div>Follows all the household's accounts</div>
                    ) : (
                      !g.linked_account_id && <div>Manual tracking, no linked account</div>
                    )}
                    {g.unconverted_currency && (
                      <div className="break-words">
                        No exchange rate for {g.unconverted_currency} yet, so{" "}
                        {isNetWorth ? "accounts in it aren't" : "the linked balance isn't"} counted.
                      </div>
                    )}

                    {g.target_date && (
                      <div className="flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-sub" strokeWidth={1.5} />
                        <span>Target {formatDate(g.target_date)}</span>
                      </div>
                    )}

                    {g.notes && <div className="break-words whitespace-pre-line">{g.notes}</div>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      </>
      )}

      {/* Emergency fund calculator */}
      {showCalcModal && (
        <Dialog
          title="Emergency fund calculator"
          description="Model a 3, 6, 9 or 12-month cushion and leave out non-essential spending"
          onClose={() => setShowCalcModal(false)}
          size="xl"
          footer={
            <button type="button" onClick={() => setShowCalcModal(false)} className={btnSecondary}>
              Close
            </button>
          }
        >
          <div className="flex flex-col gap-6">
            {/* Parameters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div role="group" aria-labelledby={`${uid}-cushion`}>
                <div id={`${uid}-cushion`} className={labelCls}>Target cushion</div>
                <div className={segmentTrack}>
                  {[3, 6, 9, 12].map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={calcMonths === m}
                      onClick={() => handleMonthsChange(m)}
                      className={segment(calcMonths === m)}
                    >
                      {m} mo
                    </button>
                  ))}
                </div>
              </div>

              <div role="group" aria-labelledby={`${uid}-lookback`}>
                <div id={`${uid}-lookback`} className={labelCls}>Spending lookback</div>
                <div className={segmentTrack}>
                  {[3, 6, 12].map((lb) => (
                    <button
                      key={lb}
                      type="button"
                      aria-pressed={calcLookback === lb}
                      onClick={() => handleLookbackChange(lb)}
                      className={segment(calcLookback === lb)}
                    >
                      Past {lb} mo
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {calcError && (
              <div role="alert" className="p-4 rounded-lg bg-negative-subtle text-base md:text-sm text-negative break-words">
                <p>Couldn't calculate the emergency fund. {calcError}</p>
                <button
                  type="button"
                  onClick={() => void fetchEmergencyCalc(calcMonths, calcLookback, excludedCatIds)}
                  className="mt-2 font-semibold underline underline-offset-4 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}

            {/* Result */}
            {calcData && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className={labelText}>{calcMonths}-month emergency target</div>
                  <Money
                    value={calcData.suggested_target_amount ?? calcData.suggested_target ?? 0}
                    className="block mt-2 font-display text-3xl font-medium leading-none text-main"
                  />
                  <p className="mt-2 text-sm text-sub">Average spending over the past {calcLookback} complete months</p>
                  {(calcData.unconverted_currencies ?? []).length > 0 && (
                    <p className="mt-1 text-sm text-sub break-words">
                      Not included: spending in {joinNaturally(calcData.unconverted_currencies ?? [])} (no exchange rate yet).
                    </p>
                  )}
                  <Figures
                    className="mt-1"
                    items={[
                      {
                        label: "Bare-bones living expenses",
                        value: calcData.monthly_average_included_expense ?? calcData.monthly_fixed_expense ?? 0,
                        suffix: "per-month",
                      },
                      {
                        label: "All spending",
                        value:
                          calcData.monthly_average_total_expense ??
                          (calcData.total_spent_in_period
                            ? calcData.total_spent_in_period / Math.max(1, calcLookback)
                            : 0),
                        suffix: "per-month",
                      },
                    ]}
                  />
                </div>

                <div className="shrink-0">
                  {canEdit && (
                    <button
                      type="button"
                      onClick={handleSaveCalcAsGoal}
                      disabled={calcSaving}
                      className={`${btnPrimary} disabled:opacity-60`}
                    >
                      <Check className="w-4 h-4" strokeWidth={1.5} />
                      <span>{calcSaving ? "Saving…" : "Save as emergency goal"}</span>
                    </button>
                  )}
                  {calcSaveError && (
                    <p role="alert" className="mt-2 text-sm text-negative break-words">
                      {calcSaveError}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Category inclusion table */}
            <div>
              <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-1 mb-2">
                <h3 className="text-base md:text-lg font-semibold text-main">Categories in the target</h3>
                <span className="text-sm text-sub">
                  Uncheck discretionary categories to model a survival budget
                </span>
              </div>

              {isPhone ? (
                <ul className="money-stack border-y border-subtle divide-y divide-subtle">
                  {(calcData?.category_breakdown || calcData?.categories || []).map((row) => {
                    const isIncluded = !excludedCatIds.includes(row.category_id);
                    return (
                      <li key={row.category_id} className={!isIncluded ? "opacity-60" : undefined}>
                        <label className="min-h-14 py-3 flex items-center gap-3 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={isIncluded}
                            onChange={() => handleToggleCategoryExclusion(row.category_id)}
                            aria-label={`Include ${row.category_name} in the target`}
                            className="size-5 shrink-0 rounded-md border-default text-accent-main focus:ring-accent-main"
                          />
                          <span className="flex-1 min-w-0">
                            <CategoryChip category={breakdownCategory(row)} />
                            <span className="block text-sm text-sub">
                              {isIncluded ? "Included" : "Excluded (discretionary)"}
                            </span>
                          </span>
                          <Money value={row.monthly_average} className="text-main text-right shrink-0" />
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : (
              <div className="border-b border-subtle">
                <table className="money-stack w-full table-fixed text-left text-sm border-collapse">
                  <thead>
                    <tr className="border-y border-subtle text-sm text-sub font-normal">
                      <th className="h-10 px-2 sm:px-3 w-14 text-center font-normal">Include</th>
                      <th className="h-10 px-2 sm:px-3 font-normal">Expense category</th>
                      <th className="h-10 px-2 sm:px-3 w-24 sm:w-32 text-right font-normal">Avg monthly spend</th>
                      <th className="h-10 px-2 sm:px-3 w-24 sm:w-36 font-normal">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {(calcData?.category_breakdown || calcData?.categories || []).map((row) => {
                      const isIncluded = !excludedCatIds.includes(row.category_id);
                      return (
                        <tr
                          key={row.category_id}
                          className={`min-h-10 bg-surface-hover transition-colors ${
                            !isIncluded ? "opacity-60" : ""
                          }`}
                        >
                          <td className="px-2 sm:px-3 text-center">
                            <input
                              type="checkbox"
                              checked={isIncluded}
                              onChange={() => handleToggleCategoryExclusion(row.category_id)}
                              aria-label={`Include ${row.category_name} in the target`}
                              className="rounded-md border-default text-accent-main focus:ring-accent-main cursor-pointer"
                            />
                          </td>
                          <td className="py-2 px-2 sm:px-3 min-w-0">
                            <CategoryChip category={breakdownCategory(row)} />
                          </td>
                          <td className="px-2 sm:px-3 text-right">
                            <Money value={row.monthly_average} className="text-main" />
                          </td>
                          <td className="px-2 sm:px-3">
                            {isIncluded ? (
                              <span className="inline-flex max-w-full rounded-md px-2 py-0.5 text-sm bg-positive-subtle text-positive">
                                Included
                              </span>
                            ) : (
                              <span className="inline-flex max-w-full break-words rounded-md px-2 py-0.5 text-sm bg-surface-subtle text-sub">
                                Excluded (discretionary)
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
            </div>
          </div>
        </Dialog>
      )}

      {/* Goal create / edit */}
      {isGoalModalOpen && (
        <Dialog
          title={editingGoal ? "Edit goal" : "New goal"}
          onClose={() => setIsGoalModalOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              <button type="button" onClick={() => setIsGoalModalOpen(false)} className={btnSecondary}>
                Cancel
              </button>
              <button type="submit" form={`${uid}-goal-form`} disabled={saving} className={`${btnPrimary} disabled:opacity-60`}>
                {saving ? "Saving…" : editingGoal ? "Save changes" : "Create goal"}
              </button>
            </>
          }
        >
          <form id={`${uid}-goal-form`} onSubmit={handleSaveGoal} className="flex flex-col gap-4">
            {saveError && (
              <p role="alert" className="p-3 rounded-lg bg-negative-subtle text-base md:text-sm text-negative break-words">
                {saveError}
              </p>
            )}
            <div>
              <label htmlFor={`${uid}-name`} className={labelCls}>Goal name *</label>
              <input
                id={`${uid}-name`}
                type="text"
                value={goalForm.name}
                onChange={(e) => setGoalForm({ ...goalForm, name: e.target.value })}
                placeholder="Down payment"
                className={inputCls}
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-type`} className={labelCls}>Goal type</label>
                <select
                  id={`${uid}-type`}
                  value={goalForm.type}
                  onChange={(e) =>
                    setGoalForm({ ...goalForm, type: e.target.value as GoalType })
                  }
                  className={inputCls}
                >
                  {Object.entries(GOAL_TYPE_META).map(([key, m]) => (
                    <option key={key} value={key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor={`${uid}-target`} className={labelCls}>
                  {formIsDebt ? "Debt to clear (CAD) *" : "Target amount (CAD) *"}
                </label>
                <NumberField
                  id={`${uid}-target`}
                  step="0.01"
                  min="1"
                  value={goalForm.target_amount}
                  onValueChange={(v) => setGoalForm({ ...goalForm, target_amount: v })}
                  className={`${inputCls} tabular-nums`}
                  required
                />
              </div>
            </div>

            {goalForm.type === "NET_WORTH" ? (
              <p className="text-base md:text-sm text-sub">{GOAL_TYPE_META.NET_WORTH.description}.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor={`${uid}-current`} className={labelCls}>
                    {formIsDebt ? "Paid off so far (CAD)" : "Current amount (CAD)"}
                  </label>
                  <NumberField
                    id={`${uid}-current`}
                    aria-describedby={`${uid}-current-hint`}
                    step="0.01"
                    min="0"
                    value={goalForm.current_amount}
                    onValueChange={(v) => setGoalForm({ ...goalForm, current_amount: v })}
                    className={`${inputCls} tabular-nums`}
                  />
                  <span id={`${uid}-current-hint`} className="mt-1 block text-sm text-sub">
                    {formIsDebt
                      ? "A linked loan or card sets this: the debt to clear, less what is still owed"
                      : "A linked account overrides this"}
                  </span>
                </div>

                <div>
                  <label htmlFor={`${uid}-account`} className={labelCls}>Linked account (optional)</label>
                  <select
                    id={`${uid}-account`}
                    value={goalForm.linked_account_id}
                    onChange={(e) =>
                      setGoalForm({ ...goalForm, linked_account_id: e.target.value })
                    }
                    className={inputCls}
                  >
                    <option value="">None (manual balance)</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({formatMoney(a.current_balance, { currency: a.currency })})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Picker
                  label="Owner"
                  value={goalForm.owner_member_id}
                  onChange={(v) => setGoalForm({ ...goalForm, owner_member_id: v })}
                  options={[{ value: "", label: "Joint / entire household" }, ...memberOptions]}
                />
              </div>

              <div>
                <label htmlFor={`${uid}-date`} className={labelCls}>Target date (optional)</label>
                <input
                  id={`${uid}-date`}
                  type="date"
                  value={goalForm.target_date}
                  onChange={(e) => setGoalForm({ ...goalForm, target_date: e.target.value })}
                  className={inputCls}
                />
              </div>
            </div>

            <div>
              <label htmlFor={`${uid}-notes`} className={labelCls}>Notes (optional)</label>
              <textarea
                id={`${uid}-notes`}
                value={goalForm.notes}
                onChange={(e) => setGoalForm({ ...goalForm, notes: e.target.value })}
                rows={2}
                placeholder="Notes"
                className="w-full px-3 py-2 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-base md:text-sm text-main placeholder:text-sub focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
          </form>
        </Dialog>
      )}

      {/* Delete confirmation */}
      {deleteTarget && (
        <Dialog
          title={`Delete the ${deleteTarget.name} goal?`}
          description="This can't be undone."
          size="sm"
          onClose={() => setDeleteTarget(null)}
          footer={
            <>
              <button type="button" onClick={() => setDeleteTarget(null)} className={btnSecondary}>
                Cancel
              </button>
              <button type="button" onClick={handleDeleteGoal} disabled={deleting} className={`${btnPrimary} disabled:opacity-60`}>
                {deleting ? "Deleting…" : "Delete goal"}
              </button>
            </>
          }
        >
          {deleteError && (
            <p role="alert" className="text-base md:text-sm text-negative break-words">
              {deleteError}
            </p>
          )}
        </Dialog>
      )}

      {/* Phone: a goal's actions */}
      {sheetGoal && (
        <ActionSheet
          open
          onClose={() => setSheetGoal(null)}
          title={sheetGoal.name}
          subtitle={(GOAL_TYPE_META[sheetGoal.type] || GOAL_TYPE_META.SAVINGS).label}
          actions={[
            { label: "Edit goal", icon: Edit2, onSelect: () => handleOpenEditGoal(sheetGoal) },
            {
              label: "Delete goal",
              icon: Trash2,
              destructive: true,
              onSelect: () => askDeleteGoal(sheetGoal.id, sheetGoal.name),
            },
          ]}
        />
      )}
    </div>
  );
};
