import React, { useEffect, useRef, useState } from "react";
import { Plus, Edit2, Trash2, Info, Users, Check, Lock, Eye, EyeOff, MoreHorizontal, Palette, Archive, ListChecks, type LucideIcon } from "lucide-react";
import type {
  Account,
  AccountType,
  AccountValuation,
  AccountVisibility,
  FxRates,
  HouseholdMember,
  LoanCompounding,
  LoanTermInput,
  PaymentFrequency,
} from "../../types";
import { api, errorMessage } from "../../services/api";
import {
  getAccountTypeMeta,
  hasPastValues,
  isAssetAccount,
  isLoanAccount,
  isRevolvingAccount,
  type AccountCategoryGroup,
} from "../../constants/canadianAccountTypes";
import { PAYMENT_FREQUENCIES, paymentFrequencyMeta } from "../../constants/paymentFrequency";
import { addMonthsIso, formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import { formatDate, formatMoney, formatPercent, joinNaturally } from "../../utils/format";
import { householdTotals } from "../../utils/householdTotals";
import { isOpenAccount } from "../../utils/accounts";
import { CloseAccountDialog } from "./CloseAccountDialog";
import { ClosedAccounts } from "./ClosedAccounts";
import { RenewTermModal } from "../loans/LoanTermDialogs";
import { useLoanPaymentEstimate } from "../loans/useLoanPaymentEstimate";
import { AccountIcon } from "../common/AccountIcon";
import { Dialog } from "../common/Dialog";
import { AccountTypePicker } from "./AccountTypePicker";
import { AccountIconPickerModal } from "./AccountIconPickerModal";
import { CanadianRulesModal } from "./CanadianRulesModal";
import { PastValuesSection } from "./PastValuesSection";
import { InstitutionAutocomplete } from "./InstitutionAutocomplete";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { NumberField } from "../common/NumberField";
import { MemberAvatar, MemberName, type MemberLike } from "../common/MemberName";
import { CreditUsage } from "./CreditUsage";
import { canReconcile } from "../reconcile/eligibility";
import { RouteLink } from "../common/RouteLink";
import { navigate } from "../../utils/route";
import { useCanEdit, useSession } from "../../hooks/useSession";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { ActionSheet, type SheetAction } from "../common/ActionSheet";
import {
  chipTab,
  iconButton,
  inputClass,
  loneText,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  selectClass,
} from "../common/ui";

const fieldLabel = "block text-sm text-sub mb-2";

/** An interest rate with only the decimals it has, up to two. */
const rateText = (rate: number) =>
  formatPercent(rate, { digits: Number.isInteger(rate) ? 0 : Number.isInteger(rate * 10) ? 1 : 2 });

/** An account's balance: the biggest thing on its card. Colour comes from the card. */
const balanceFigure = "font-display text-3xl md:text-4xl font-medium leading-none";

/** Number fields are `null` while blank, so a cleared field stays cleared. */
interface AccountForm {
  name: string;
  type: AccountType;
  institution: string;
  account_number_mask: string;
  icon: string;
  color: string;
  owner_member_ids: string[];
  visibility: AccountVisibility;
  current_balance: number | null;
  credit_limit: number | null;
  payment_due_day: number | null;
  interest_rate: number | null;
  loan_term_months: number | null;
  loan_original_principal: number | null;
  loan_origination_date: string;
  monthly_payment: number | null;
  escrow_payment: number | null;
  payment_frequency: PaymentFrequency;
  compounding: LoanCompounding;
  balance_as_of_date: string;
  term_start_date: string;
  term_length_months: number | null;
  amort_years: number | null;
  amort_months: number | null;
  next_payment_date: string;
  /** Revolving lines: interest-only by default, or a percentage of the balance. */
  minimum_payment_mode: MinimumPaymentMode;
  minimum_payment_percent: number | null;
}

type MinimumPaymentMode = "INTEREST" | "PERCENT";

interface VisibilityOption {
  value: AccountVisibility;
  label: string;
  hint: string;
  icon: LucideIcon;
  /** Background of its chip and of its icon in the Edit dialog. */
  tint: string;
}

const VISIBILITY_OPTIONS: ReadonlyArray<VisibilityOption> = [
  { value: "HOUSEHOLD", label: "Household", hint: "Everyone sees it and its transactions.", icon: Eye, tint: "bg-surface-subtle" },
  {
    value: "TOTALS",
    label: "Totals only",
    hint: "Others see it in household totals, not its name, details or transactions.",
    icon: EyeOff,
    tint: "bg-warning-subtle",
  },
  { value: "PRIVATE", label: "Private", hint: "Only its owners know it exists.", icon: Lock, tint: "bg-accent-subtle" },
];

const visibilityOption = (v: AccountVisibility | null | undefined): VisibilityOption =>
  VISIBILITY_OPTIONS.find((o) => o.value === (v ?? "HOUSEHOLD")) ?? VISIBILITY_OPTIONS[0];

/** Who can see an account: Household, Totals only or Private, as plain text with its icon. */
const VisibilityLabel: React.FC<{ visibility: AccountVisibility | null | undefined }> = ({ visibility }) => {
  const opt = visibilityOption(visibility);
  const Icon = opt.icon;
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-sm text-sub break-words" title={opt.hint}>
      <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      {opt.label}
    </span>
  );
};

/** The account's owners as people: a household member where we know them, else the name the server sent. */
function accountOwners(acc: Account, members: HouseholdMember[] | undefined): MemberLike[] {
  const ids = acc.owner_member_ids ?? [];
  const names = acc.owner_names ?? [];
  if (ids.length === 0) return names.map((name) => ({ name }));
  return ids.flatMap((id, i) => {
    const member = members?.find((m) => m.id === id);
    if (member) return [member];
    return names[i] ? [{ id, name: names[i] }] : [];
  });
}

/** Who owns an account: each owner's avatar and name as plain text. Joint accounts list everyone. */
const AccountOwners: React.FC<{ acc: Account; members: HouseholdMember[] | undefined }> = ({ acc, members }) => {
  const owners = accountOwners(acc, members);
  // Only a household with no members yet has accounts nobody owns.
  if (owners.length === 0) return null;
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      {owners.map((owner, i) => (
        <MemberName key={owner.id ?? `${owner.name}-${i}`} member={owner} />
      ))}
    </span>
  );
};

const MINIMUM_PAYMENT_MODES: ReadonlyArray<readonly [MinimumPaymentMode, string]> = [
  ["INTEREST", "Interest only"],
  ["PERCENT", "% of balance"],
];

function emptyForm(type: AccountType): AccountForm {
  const meta = getAccountTypeMeta(type);
  return {
    name: "",
    type,
    institution: "",
    account_number_mask: "",
    icon: meta.defaultIcon,
    color: meta.defaultColor,
    owner_member_ids: [],
    visibility: "HOUSEHOLD",
    current_balance: null,
    credit_limit: null,
    payment_due_day: null,
    interest_rate: null,
    loan_term_months: null,
    loan_original_principal: null,
    loan_origination_date: "",
    monthly_payment: null,
    escrow_payment: null,
    payment_frequency: "MONTHLY",
    compounding: type === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY",
    balance_as_of_date: todayIsoDate(),
    term_start_date: "",
    term_length_months: null,
    amort_years: null,
    amort_months: null,
    next_payment_date: "",
    minimum_payment_mode: "INTEREST",
    minimum_payment_percent: null,
  };
}

/** Mirrors the backend: interest-only, or % of balance but never below the interest. */
function estimateMinimumPayment(form: AccountForm): number {
  const balance = Math.abs(form.current_balance ?? 0);
  const interest = (balance * (form.interest_rate ?? 0)) / 100 / 12;
  if (form.minimum_payment_mode === "PERCENT" && form.minimum_payment_percent) {
    return Math.max(interest, (balance * form.minimum_payment_percent) / 100);
  }
  return interest;
}

interface AccountsManagerViewProps {
  accounts: Account[];
  /** Rates to the household currency, for the page's totals. */
  fxRates?: FxRates;
  householdMembers?: HouseholdMember[];
  onAccountsModified: () => void;
  onManageHousehold?: () => void;
}

export const AccountsManagerView: React.FC<AccountsManagerViewProps> = ({
  accounts,
  fxRates,
  householdMembers,
  onAccountsModified,
  onManageHousehold,
}) => {
  useEffect(() => {
    const previous = document.title;
    document.title = "Accounts · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const canEdit = useCanEdit();
  const { me } = useSession();
  const myMemberId = me?.member_id ?? null;
  const sharedHousehold = !!me?.shared_household;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<Account | null>(null);
  const [isIconPickerOpen, setIsIconPickerOpen] = useState(false);
  const [ruleModalType, setRuleModalType] = useState<AccountType | null>(null);
  const [activeFilterCategory, setActiveFilterCategory] = useState<
    AccountCategoryGroup | "ALL" | "ASSETS" | "LIABILITIES"
  >("ALL");

  const [directCustomizingAccount, setDirectCustomizingAccount] = useState<Account | null>(null);
  const [renewingAccount, setRenewingAccount] = useState<Account | null>(null);
  const isPhone = useIsPhone();
  const [sheetAccount, setSheetAccount] = useState<Account | null>(null);
  const [closingAccount, setClosingAccount] = useState<Account | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const movedRef = useRef(false);

  /** Closing and reopening move the card elsewhere, taking the focused button with it. */
  const handleMoved = () => {
    setClosingAccount(null);
    movedRef.current = true;
    onAccountsModified();
  };
  // Only once the reloaded list is in: until then the dialog hands focus back
  // to a button that is about to go.
  useEffect(() => {
    if (!movedRef.current) return;
    movedRef.current = false;
    headingRef.current?.focus();
  }, [accounts]);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);

  const [formData, setFormData] = useState<AccountForm>(() => emptyForm("CHECKING"));
  const estimatedMinimum = estimateMinimumPayment(formData);
  const formAmortMonths = (formData.amort_years ?? 0) * 12 + (formData.amort_months ?? 0);
  // A term loan's payment (when left blank) and one period's interest, from the server.
  const loanEstimate = useLoanPaymentEstimate(
    isLoanAccount(formData.type) &&
      !isRevolvingAccount(formData.type) &&
      (formData.current_balance ?? 0) > 0 &&
      formData.interest_rate !== null
      ? {
          principal: formData.current_balance ?? 0,
          interest_rate: formData.interest_rate,
          compounding: formData.compounding,
          payment_frequency: formData.payment_frequency,
          amortization_months:
            formData.monthly_payment === null && formAmortMonths > 0 ? formAmortMonths : null,
        }
      : null,
  );
  // The form as it opened: balances are only sent when changed, so saving from
  // a page left open doesn't put an old balance back.
  const initialForm = useRef<AccountForm>(formData);

  const handleOpenCreate = () => {
    setEditingAccount(null);
    const form = { ...emptyForm("CHECKING"), owner_member_ids: myMemberId ? [myMemberId] : [] };
    initialForm.current = form;
    setFormData(form);
    setSaveError(null);
    setIsModalOpen(true);
  };

  // Mirrors the server: only an account's owners decide who sees it.
  const canChangeVisibility =
    !editingAccount ||
    (editingAccount.owner_member_ids ?? []).length === 0 ||
    (!!myMemberId && (editingAccount.owner_member_ids ?? []).includes(myMemberId));
  const hidingNeedsMe =
    formData.visibility !== "HOUSEHOLD" && (!myMemberId || !formData.owner_member_ids.includes(myMemberId));

  // Every account has an owner once there is anyone to own it.
  const needsOwner = (householdMembers?.length ?? 0) > 0 && formData.owner_member_ids.length === 0;

  const toggleOwner = (memberId: string) =>
    setFormData((prev) => ({
      ...prev,
      owner_member_ids: prev.owner_member_ids.includes(memberId)
        ? prev.owner_member_ids.filter((id) => id !== memberId)
        : [...prev.owner_member_ids, memberId],
    }));

  const handleOpenEdit = (acc: Account) => {
    setEditingAccount(acc);
    setSaveError(null);
    const meta = getAccountTypeMeta(acc.type);
    const ct = acc.current_term;
    const totalAmort = ct?.amortization_months ?? acc.loan_term_months ?? null;
    // `|| null` leaves stored zeros blank, so there's no 0 to delete before typing.
    const form: AccountForm = {
      name: acc.name,
      type: acc.type,
      institution: acc.institution || "",
      account_number_mask: acc.account_number_mask || "",
      icon: acc.icon || meta.defaultIcon,
      color: acc.color || meta.defaultColor,
      owner_member_ids: acc.owner_member_ids ?? [],
      visibility: acc.visibility ?? "HOUSEHOLD",
      current_balance: ct?.balance_as_of ?? (acc.current_balance || null),
      credit_limit: acc.credit_limit || null,
      payment_due_day: acc.payment_due_day ?? null,
      interest_rate: ct?.interest_rate ?? (acc.interest_rate || null),
      loan_term_months: acc.loan_term_months || null,
      loan_original_principal: acc.loan_original_principal || null,
      loan_origination_date: acc.loan_origination_date ? acc.loan_origination_date.slice(0, 10) : "",
      monthly_payment: ct?.payment ?? (acc.monthly_payment || null),
      escrow_payment: ct?.escrow ?? (acc.escrow_payment || null),
      payment_frequency: ct?.payment_frequency ?? acc.payment_frequency ?? "MONTHLY",
      compounding:
        ct?.compounding ?? acc.compounding ?? (acc.type === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY"),
      balance_as_of_date: ct?.balance_as_of_date ?? acc.balance_anchor_date ?? todayIsoDate(),
      term_start_date: ct?.start_date ?? "",
      term_length_months: ct?.term_months ?? null,
      amort_years: totalAmort ? Math.floor(totalAmort / 12) || null : null,
      amort_months: totalAmort ? totalAmort % 12 || null : null,
      next_payment_date: ct?.next_payment_date ?? "",
      minimum_payment_mode: acc.minimum_payment_percent ? "PERCENT" : "INTEREST",
      minimum_payment_percent: acc.minimum_payment_percent || null,
    };
    initialForm.current = form;
    setFormData(form);
    setIsModalOpen(true);
  };

  /** Past values save on their own. A new current value also moves the open form
   * on, except where the person has already typed something else. */
  const handlePastValuesChanged = (current: AccountValuation | null) => {
    if (current) {
      const before = initialForm.current;
      const after = { current_balance: current.value || null, balance_as_of_date: current.as_of_date };
      initialForm.current = { ...before, ...after };
      setFormData((prev) =>
        prev.current_balance === before.current_balance && prev.balance_as_of_date === before.balance_as_of_date
          ? { ...prev, ...after }
          : prev,
      );
    }
    onAccountsModified();
  };

  const handleTypeChange = (newType: AccountType) => {
    const meta = getAccountTypeMeta(newType);
    setFormData((prev) => ({
      ...prev,
      type: newType,
      icon: meta.defaultIcon,
      color: meta.defaultColor,
      compounding: newType === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY",
    }));
  };

  /** Type-specific fields. A blank amount is saved as 0; `undefined` leaves it untouched. */
  const typeSpecificFields = (formData: AccountForm): Partial<Omit<Account, "current_term">> & {
    current_term?: LoanTermInput | null;
  } => {
    const { type } = formData;
    const loan = isLoanAccount(type);
    const revolving = isRevolvingAccount(type);
    const termLoan = loan && !revolving;
    const totalAmort = (formData.amort_years ?? 0) * 12 + (formData.amort_months ?? 0);
    const effectiveAmort = totalAmort > 0 ? totalAmort : formData.loan_term_months;

    let currentTerm: LoanTermInput | undefined;
    if (
      termLoan &&
      (formData.term_length_months ||
        (formData.interest_rate !== null && (formData.monthly_payment !== null || (effectiveAmort ?? 0) > 0)))
    ) {
      const asOfDate = formData.balance_as_of_date || todayIsoDate();
      const startDate = formData.term_start_date || asOfDate;
      currentTerm = {
        start_date: startDate,
        balance_as_of_date: asOfDate,
        balance_as_of: Math.abs(formData.current_balance ?? 0),
        next_payment_date: formData.next_payment_date || null,
        interest_rate: formData.interest_rate ?? 0,
        compounding: formData.compounding,
        payment_frequency: formData.payment_frequency,
        payment: formData.monthly_payment ?? null,
        escrow: type === "MORTGAGE" ? formData.escrow_payment ?? 0 : undefined,
        term_months: formData.term_length_months ?? 60,
        amortization_months: totalAmort > 0 ? totalAmort : formData.loan_term_months ?? null,
      };
    }

    return {
      credit_limit: type === "CREDIT_CARD" ? formData.credit_limit ?? 0 : undefined,
      payment_due_day: type === "CREDIT_CARD" ? formData.payment_due_day : undefined,
      interest_rate: loan ? formData.interest_rate ?? 0 : undefined,
      // A revolving line has no term, original principal or fixed payment: clear them.
      loan_term_months: revolving ? null : loan ? (effectiveAmort ?? 0) : undefined,
      loan_original_principal: revolving
        ? null
        : loan
          ? formData.loan_original_principal ?? 0
          : undefined,
      loan_origination_date:
        termLoan && formData.loan_origination_date
          ? `${formData.loan_origination_date}T00:00:00`
          : termLoan && editingAccount
            ? null
            : undefined,
      monthly_payment: revolving ? null : loan ? formData.monthly_payment ?? 0 : undefined,
      payment_frequency: termLoan ? formData.payment_frequency : undefined,
      compounding: termLoan ? formData.compounding : undefined,
      current_term: currentTerm,
      minimum_payment_percent: revolving
        ? formData.minimum_payment_mode === "PERCENT"
          ? formData.minimum_payment_percent
          : null
        : undefined,
      escrow_payment: type === "MORTGAGE" ? formData.escrow_payment ?? 0 : undefined,
    };
  };

  const dueDay = formData.payment_due_day;
  const dueDayError =
    formData.type === "CREDIT_CARD" && dueDay !== null && !(Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31)
      ? "Enter a whole number from 1 to 31."
      : undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || dueDayError) return;
    const balance = formData.current_balance ?? 0;
    const anchorChanged =
      (initialForm.current.current_balance ?? 0) !== balance ||
      initialForm.current.balance_as_of_date !== formData.balance_as_of_date;
    const sendAnchor = editingAccount ? anchorChanged : balance !== 0;
    const details = typeSpecificFields(formData);
    if (
      editingAccount?.current_term &&
      JSON.stringify(details.current_term) === JSON.stringify(typeSpecificFields(initialForm.current).current_term)
    ) {
      // The term carries the loan's balance; an untouched one stays as the server has it.
      details.current_term = undefined;
    }
    // A cleared field must be sent as null when editing, or the old value stays.
    const blank = editingAccount ? null : undefined;
    const common = {
      name: formData.name,
      institution: formData.institution || blank,
      account_number_mask: formData.account_number_mask || blank,
      owner_member_ids: formData.owner_member_ids,
      ...(sharedHousehold && canChangeVisibility ? { visibility: formData.visibility } : {}),
      icon: formData.icon || null,
      color: formData.color || null,
      ...(sendAnchor
        ? { current_balance: balance, balance_as_of_date: formData.balance_as_of_date || todayIsoDate() }
        : {}),
      ...details,
    };
    setSaving(true);
    setSaveError(null);
    try {
      if (editingAccount) {
        await api.updateAccount(editingAccount.id, common);
      } else {
        await api.createAccount({ ...common, type: formData.type, currency: "CAD" });
      }
      closeModal();
      onAccountsModified();
    } catch (err) {
      setSaveError(`Couldn't save the account. ${errorMessage(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDirectGlyphSave = async (newIcon: string, newColor: string) => {
    if (!directCustomizingAccount) return;
    // A failure is thrown to the picker, which says so inside its own dialog.
    await api.updateAccount(directCustomizingAccount.id, {
      icon: newIcon,
      color: newColor,
    });
    setDirectCustomizingAccount(null);
    onAccountsModified();
  };

  // Deleting lives inside Edit, behind a confirmation in the dialog itself.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const closeModal = () => {
    setIsModalOpen(false);
    setSaveError(null);
    setConfirmingDelete(false);
    setDeleteError(null);
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccount(editingAccount.id);
      closeModal();
      onAccountsModified();
    } catch (err: any) {
      setDeleteError(errorMessage(err, "The account could not be deleted."));
    } finally {
      setDeleting(false);
    }
  };

  // Everything counted and listed above the closed section is open accounts.
  const openAccounts = accounts.filter(isOpenAccount);
  const closedAccounts = accounts.filter((a) => !isOpenAccount(a) && !a.redacted);
  const totals = householdTotals(openAccounts, fxRates);

  const filterTabs: Array<{
    id: AccountCategoryGroup | "ALL" | "ASSETS" | "LIABILITIES";
    label: string;
    count: number;
  }> = [
    { id: "ALL", label: "All accounts", count: openAccounts.length },
    {
      id: "ASSETS",
      label: "Assets",
      count: openAccounts.filter((a) => isAssetAccount(a.type)).length,
    },
    {
      id: "LIABILITIES",
      label: "Liabilities",
      count: openAccounts.filter((a) => !isAssetAccount(a.type)).length,
    },
    {
      id: "REGISTERED",
      label: "Registered (TFSA/RRSP)",
      count: openAccounts.filter(
        (a) => getAccountTypeMeta(a.type).category === "REGISTERED"
      ).length,
    },
    {
      id: "INVESTMENT",
      label: "Non-registered investments",
      count: openAccounts.filter(
        (a) => getAccountTypeMeta(a.type).category === "INVESTMENT"
      ).length,
    },
    {
      id: "CASH",
      label: "Cash and banking",
      count: openAccounts.filter(
        (a) => getAccountTypeMeta(a.type).category === "CASH"
      ).length,
    },
    {
      id: "DEBT",
      label: "Loans and debt",
      count: openAccounts.filter(
        (a) => getAccountTypeMeta(a.type).category === "DEBT"
      ).length,
    },
    {
      id: "ASSET",
      label: "Physical assets",
      count: openAccounts.filter(
        (a) => getAccountTypeMeta(a.type).category === "ASSET"
      ).length,
    },
  ];

  const displayedAccounts = openAccounts.filter((a) => {
    if (activeFilterCategory === "ALL") return true;
    if (activeFilterCategory === "ASSETS") return isAssetAccount(a.type);
    if (activeFilterCategory === "LIABILITIES") return !isAssetAccount(a.type);
    return getAccountTypeMeta(a.type).category === activeFilterCategory;
  });

  const dialogFooter =
    confirmingDelete && editingAccount ? (
      <div role="alert" className="w-full rounded-lg bg-negative-subtle p-4">
        <p className="text-base text-main break-words">
          <span className="font-semibold">Delete {editingAccount.name}?</span> This removes the account and
          every transaction in it. It can&rsquo;t be undone.
        </p>
        {deleteError && <p className="mt-2 text-base md:text-sm text-negative break-words">{deleteError}</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            autoFocus
            onClick={() => {
              setConfirmingDelete(false);
              setDeleteError(null);
              requestAnimationFrame(() => deleteButtonRef.current?.focus());
            }}
            className={secondaryButton}
          >
            Keep account
          </button>
          <button
            type="button"
            onClick={handleDelete}
            disabled={deleting}
            aria-busy={deleting}
            aria-label={deleting ? undefined : `Delete for good: ${editingAccount.name}`}
            className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            {deleting ? "Deleting…" : "Delete for good"}
          </button>
        </div>
      </div>
    ) : (
      <>
        {saveError && (
          <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
            {saveError}
          </p>
        )}
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          {editingAccount && canEdit ? (
            <button
              ref={deleteButtonRef}
              type="button"
              onClick={() => setConfirmingDelete(true)}
              aria-label={`Delete account ${editingAccount.name}`}
              className="h-11 md:h-10 px-3 -ml-3 inline-flex items-center gap-2 rounded-lg text-negative hover:bg-negative-subtle text-base md:text-sm font-semibold transition-colors cursor-pointer"
            >
              <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              Delete account
            </button>
          ) : (
            <span />
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={closeModal} className={secondaryButton}>
              Cancel
            </button>
            <button
              type="submit"
              form="account-form"
              className={`${primaryButton} disabled:opacity-50 disabled:cursor-default`}
              disabled={saving || needsOwner || (sharedHousehold && canChangeVisibility && hidingNeedsMe)}
              aria-busy={saving}
            >
              {saving ? "Saving…" : editingAccount ? "Save changes" : "Create account"}
            </button>
          </div>
        </div>
      </>
    );

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      {/* Header */}
      <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 ref={headingRef} tabIndex={-1} className="text-3xl md:text-4xl leading-tight font-semibold text-main outline-none">
            Accounts
          </h1>
          <p className="text-sm text-sub mt-1">
            Registered accounts (TFSA, RRSP, FHSA, RESP), deposit accounts, mortgages and loans
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onManageHousehold && (
            <button type="button" onClick={onManageHousehold} className={secondaryButton}>
              <Users className="w-4 h-4" strokeWidth={1.5} /> Manage household
            </button>
          )}
          {canEdit && (
          <button onClick={handleOpenCreate} className={primaryButton}>
            <Plus className="w-4 h-4" strokeWidth={1.5} /> Add account
          </button>
          )}
        </div>
      </header>

      {/* Totals, set straight on the page */}
      <div>
        <Stats className="text-main">
          <Stat label="Assets" value={totals.assets} />
          <Stat label="Debt" value={totals.debt} tone="plain" />
          <Stat label="Net position" value={totals.netWorth} />
        </Stats>
        {totals.unconverted.length > 0 && (
          <p className="mt-2 text-sm text-sub break-words">
            Not included: balances in {joinNaturally(totals.unconverted)} (no exchange rate yet).
          </p>
        )}
      </div>

      <section className={section}>
      {/* Filter Category Tabs */}
      <div role="group" aria-label="Filter accounts" className="flex flex-wrap items-center gap-x-1 border-b border-subtle">
        {filterTabs.map((tab) => {
          const isActive = activeFilterCategory === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveFilterCategory(tab.id)}
              aria-pressed={isActive}
              className={chipTab(isActive)}
            >
              <span>{tab.label}</span>
              <span className="text-sm tabular-nums font-normal text-sub">{tab.count}</span>
            </button>
          );
        })}
      </div>

      {/* Accounts, as a ruled grid of open items */}
      {displayedAccounts.length > 0 ? (
        <div className="money-stack mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-10">
          {displayedAccounts.map((acc) => {
            const meta = getAccountTypeMeta(acc.type);
            const isAsset = isAssetAccount(acc.type);

            if (acc.redacted) {
              return (
                <div key={acc.id} className="min-w-0 py-6 border-b border-subtle flex flex-col justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-10 w-10 shrink-0 rounded-lg bg-surface-subtle flex items-center justify-center">
                      <Lock className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <h3 className="text-lg font-medium text-main break-words">{acc.name}</h3>
                      <p className="text-sm text-sub break-words mt-0.5">
                        {meta.shortName} · shared as totals only
                      </p>
                    </div>
                  </div>
                  <div className="mt-6 flex flex-col items-end text-right text-main">
                    {!isAsset && (
                      <span className="mb-1 text-sm text-sub">{acc.current_balance < 0 ? "In credit" : "Debt"}</span>
                    )}
                    <Money
                      value={isAsset ? acc.current_balance : Math.abs(acc.current_balance)}
                      tone={isAsset ? "auto" : "plain"}
                      currency={acc.currency}
                      className={balanceFigure}
                    />
                  </div>
                </div>
              );
            }

            return (
              // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- phone-only tap target; the "details and actions" button inside is the keyboard equivalent
              <div
                key={acc.id}
                className="min-w-0 py-6 border-b border-subtle flex flex-col justify-between"
                onClick={
                  isPhone
                    ? (e) => {
                        // Tapping the card opens its sheet; its own controls still work.
                        if (!(e.target as HTMLElement).closest("button, a, input, select")) setSheetAccount(acc);
                      }
                    : undefined
                }
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <AccountIcon
                        type={acc.type}
                        icon={acc.icon}
                        color={acc.color}
                        size="xl"
                        editable={!isPhone}
                        onClick={isPhone ? undefined : () => setDirectCustomizingAccount(acc)}
                        title={isPhone ? undefined : "Change icon and colour"}
                      />
                      <div className="min-w-0">
                        <h3 className="text-lg font-medium text-main break-words">
                          {acc.name}
                        </h3>
                        <p className="text-sm text-sub break-words mt-0.5">
                          {acc.institution || meta.shortName}
                          {acc.account_number_mask ? ` ··${acc.account_number_mask}` : ""}
                        </p>
                      </div>
                    </div>

                    {isPhone ? (
                      <button
                        type="button"
                        aria-label={`${acc.name}: details and actions`}
                        onClick={() => setSheetAccount(acc)}
                        className={iconButton}
                      >
                        <MoreHorizontal className="w-5 h-5" strokeWidth={1.75} />
                      </button>
                    ) : (
                    <div className="flex items-center shrink-0">
                      <button
                        type="button"
                        title="Canadian rules"
                        aria-label={`Canadian rules for ${acc.name}`}
                        onClick={() => setRuleModalType(acc.type)}
                        className={iconButton}
                      >
                        <Info className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                      {canEdit && (<>
                      <button
                        type="button"
                        title="Edit account"
                        aria-label={`Edit ${acc.name}`}
                        onClick={() => handleOpenEdit(acc)}
                        className={iconButton}
                      >
                        <Edit2 className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        title="Close account"
                        aria-label={`Close account ${acc.name}`}
                        onClick={() => setClosingAccount(acc)}
                        className={iconButton}
                      >
                        <Archive className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                      </>)}
                    </div>
                    )}
                  </div>

                  {/* Who owns it and who can see it */}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <AccountOwners acc={acc} members={householdMembers} />
                    {(sharedHousehold || (acc.visibility ?? "HOUSEHOLD") !== "HOUSEHOLD") && (
                      <VisibilityLabel visibility={acc.visibility} />
                    )}
                  </div>
                </div>

                {/* Balance & Financial Details */}
                <div className="mt-6 space-y-2">
                  <div className="flex flex-col items-end text-right text-main">
                    {!isAsset && (
                      <span className="mb-1 text-sm text-sub">{acc.current_balance < 0 ? "In credit" : "Debt"}</span>
                    )}
                    <Money
                      value={isAsset ? acc.current_balance : Math.abs(acc.current_balance)}
                      tone={isAsset ? "auto" : "plain"}
                      currency={acc.currency}
                      className={balanceFigure}
                    />
                  </div>

                  {canEdit && !isPhone && canReconcile(acc) && (
                    <div className="flex justify-end">
                      <RouteLink
                        view="ledger"
                        params={{ section: "reconcile", account: acc.id }}
                        aria-label={`Reconcile ${acc.name}`}
                        className={`${secondaryButton} -mr-4`}
                      >
                        Reconcile
                      </RouteLink>
                    </div>
                  )}

                  {acc.type === "CREDIT_CARD" && !acc.credit_limit && (
                    <button
                      type="button"
                      onClick={() => handleOpenEdit(acc)}
                      className="min-h-11 md:min-h-0 text-left text-sm text-sub hover:text-main underline-offset-4 hover:underline cursor-pointer"
                    >
                      Add a credit limit to see credit left
                    </button>
                  )}

                  {acc.interest_rate ? (
                    <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-sub">
                      <span>Interest rate (APR)</span>
                      <span className="tabular-nums text-main">{rateText(acc.interest_rate)}</span>
                    </div>
                  ) : null}

                  {acc.credit_limit ? (
                    <div className="pt-1">
                      <CreditUsage balance={acc.current_balance} limit={acc.credit_limit} currency={acc.currency} />
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className={`py-16 px-4 text-center flex flex-col items-center gap-6 ${loneText}`}>
          <p>No accounts in this category</p>
          {canEdit && (
          <button onClick={handleOpenCreate} className={primaryButton}>
            <Plus className="w-4 h-4" strokeWidth={1.5} /> Add account
          </button>
          )}
        </div>
      )}
      </section>

      <ClosedAccounts accounts={closedAccounts} canEdit={canEdit} onChanged={handleMoved} />

      {closingAccount && (
        <CloseAccountDialog account={closingAccount} onClose={() => setClosingAccount(null)} onClosed={handleMoved} />
      )}

      {/* Create / Edit Modal */}
      {isModalOpen && (
        <Dialog
          onClose={closeModal}
          size="lg"
          dismissOnBackdrop={false}
          initialFocusRef={nameRef}
          title={editingAccount ? "Edit account" : "Add account"}
          footer={dialogFooter}
        >
          <form id="account-form" onSubmit={handleSubmit}>
            <div className="space-y-6 text-base">
              {/* Account Type Picker */}
              <div>
                <span id="acc-type-label" className={fieldLabel}>Account type</span>
                <AccountTypePicker
                  labelledBy="acc-type-label"
                  value={formData.type}
                  onChange={handleTypeChange}
                />
              </div>

              {/* Owners (household members) */}
              <fieldset aria-describedby={needsOwner ? "account-owners-hint" : undefined}>
                <legend className={fieldLabel}>Owners</legend>
                {householdMembers && householdMembers.length > 0 ? (
                  <>
                  <div className="flex flex-wrap gap-2">
                    {householdMembers.map((m) => {
                      const selected = formData.owner_member_ids.includes(m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => toggleOwner(m.id)}
                          className={`min-h-11 md:min-h-9 px-3 py-1 inline-flex max-w-full items-center gap-2 rounded-lg border text-left text-base md:text-sm break-words transition-colors cursor-pointer ${
                            selected
                              ? "border-[var(--accent-primary)] text-main font-semibold"
                              : "border-control text-sub hover:text-main"
                          }`}
                        >
                          <MemberAvatar member={m} size={20} />
                          <span className="min-w-0">{m.name}</span>
                          {selected && <Check className="w-4 h-4 shrink-0 text-accent-subtle" strokeWidth={2} aria-hidden="true" />}
                        </button>
                      );
                    })}
                  </div>
                  {needsOwner && (
                    <p id="account-owners-hint" role="alert" className="mt-2 text-base md:text-sm text-warning">
                      Choose at least one owner.
                    </p>
                  )}
                  </>
                ) : (
                  <p className="text-base md:text-sm text-sub">No household members yet</p>
                )}
              </fieldset>

              {sharedHousehold && (
                <fieldset disabled={!canChangeVisibility}>
                  <legend className={fieldLabel}>Who can see it</legend>
                  <div className="space-y-2">
                    {VISIBILITY_OPTIONS.map((opt) => {
                      const Icon = opt.icon;
                      return (
                      <label
                        key={opt.value}
                        className={`flex items-start gap-3 p-3 rounded-lg cursor-pointer transition-colors ${
                          formData.visibility === opt.value ? "bg-accent-subtle" : "bg-surface-hover"
                        } ${canChangeVisibility ? "" : "opacity-60 cursor-default"}`}
                      >
                        <input
                          type="radio"
                          name="account-visibility"
                          value={opt.value}
                          checked={formData.visibility === opt.value}
                          onChange={() => setFormData({ ...formData, visibility: opt.value })}
                          className="mt-2.5"
                        />
                        <span className={`size-9 shrink-0 rounded-full inline-flex items-center justify-center text-main ${opt.tint}`}>
                          <Icon className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
                        </span>
                        <span className="min-w-0">
                          <span className="block text-base md:text-sm font-medium text-main break-words">{opt.label}</span>
                          <span className="block text-sm text-sub break-words">{opt.hint}</span>
                        </span>
                      </label>
                      );
                    })}
                  </div>
                  {!canChangeVisibility && (
                    <p className="text-sm text-sub mt-2">Only this account&rsquo;s owners can change who sees it.</p>
                  )}
                  {canChangeVisibility && hidingNeedsMe && (
                    <p role="alert" className="text-sm text-negative mt-2">
                      Add yourself as an owner to hide it from others.
                    </p>
                  )}
                </fieldset>
              )}

              {/* Account Name with Integrated Glyph Trigger */}
              <div>
                <label htmlFor="acc-name" className={fieldLabel}>Account name</label>
                <div className="flex items-center gap-3">
                  <AccountIcon
                    type={formData.type}
                    icon={formData.icon}
                    color={formData.color}
                    size="2xl"
                    editable={true}
                    onClick={() => setIsIconPickerOpen(true)}
                    title="Change icon and colour"
                  />
                  <div className="flex-1 min-w-0">
                    <input
                      id="acc-name"
                      ref={nameRef}
                      type="text"
                      placeholder="Account name"
                      value={formData.name}
                      onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                      className={inputClass}
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Institution & Account Mask */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor="acc-institution" className={fieldLabel}>Institution</label>
                  <InstitutionAutocomplete
                    id="acc-institution"
                    value={formData.institution}
                    onChange={(val) => setFormData({ ...formData, institution: val })}
                  />
                </div>
                <div>
                  <label htmlFor="acc-mask" className={fieldLabel}>Account mask</label>
                  <input
                    id="acc-mask"
                    type="text"
                    placeholder="*1234"
                    value={formData.account_number_mask}
                    onChange={(e) =>
                      setFormData({ ...formData, account_number_mask: e.target.value })
                    }
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              </div>

              {/* Balance, with the date it is true for (investments are valued from holdings) */}
              {getAccountTypeMeta(formData.type).category === "INVESTMENT" ? (
                <div>
                  <label htmlFor="acc-balance" className={fieldLabel}>
                    {isAssetAccount(formData.type) ? "Current balance" : "Amount owed"}
                  </label>
                  <NumberField
                    id="acc-balance"
                    step="0.01"
                    placeholder="0.00"
                    value={formData.current_balance}
                    onValueChange={(v) => setFormData({ ...formData, current_balance: v })}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label htmlFor="acc-amount-owed" className={fieldLabel}>
                        {isAssetAccount(formData.type) ? "Current balance" : "Amount owed"}
                      </label>
                      <NumberField
                        id="acc-amount-owed"
                        step="0.01"
                        placeholder="0.00"
                        value={formData.current_balance}
                        onValueChange={(v) => setFormData({ ...formData, current_balance: v })}
                        className={`${inputClass} tabular-nums`}
                      />
                    </div>
                    <div>
                      <label htmlFor="acc-balance-date" className={fieldLabel}>
                        As of date
                      </label>
                      <input
                        id="acc-balance-date"
                        type="date"
                        value={formData.balance_as_of_date}
                        onChange={(e) =>
                          setFormData({ ...formData, balance_as_of_date: e.target.value })
                        }
                        className={`${inputClass} tabular-nums`}
                      />
                    </div>
                  </div>
                  <p className="text-xs text-sub mt-1">
                    The balance on your statement or your bank&apos;s site for that date. Transactions
                    after it adjust it.
                  </p>
                </div>
              )}

              {/* Credit Limit for Credit Cards */}
              {formData.type === "CREDIT_CARD" && (
                <div>
                  <label htmlFor="acc-credit-limit" className={fieldLabel}>Credit limit</label>
                  <NumberField
                    id="acc-credit-limit"
                    step="0.01"
                    min="0"
                    placeholder="10000"
                    value={formData.credit_limit}
                    onValueChange={(v) => setFormData({ ...formData, credit_limit: v })}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              )}

              {formData.type === "CREDIT_CARD" && (
                <div>
                  <label htmlFor="acc-payment-due-day" className={fieldLabel}>Payment due day (optional)</label>
                  <NumberField
                    id="acc-payment-due-day"
                    step="1"
                    min="1"
                    max="31"
                    value={formData.payment_due_day}
                    onValueChange={(v) => setFormData({ ...formData, payment_due_day: v })}
                    error={dueDayError}
                    aria-describedby="acc-payment-due-day-hint"
                    className={`${inputClass} tabular-nums`}
                  />
                  <p id="acc-payment-due-day-hint" className="text-xs text-sub mt-1 break-words">
                    Day of the month your card payment is due. Used in the cash flow forecast.
                  </p>
                </div>
              )}

              {/* Revolving line of credit: rate and minimum payment, no term */}
              {isRevolvingAccount(formData.type) && (
                <>
                  <div>
                    <label htmlFor="acc-revolving-rate" className={fieldLabel}>Interest rate (APR %)</label>
                    <NumberField
                      id="acc-revolving-rate"
                      step="0.01"
                      placeholder="7.2"
                      value={formData.interest_rate}
                      onValueChange={(v) => setFormData({ ...formData, interest_rate: v })}
                      className={`${inputClass} tabular-nums`}
                    />
                  </div>

                  <div>
                    <span className={fieldLabel} id="min-payment-label">Minimum payment</span>
                    <div className="flex flex-wrap items-center gap-3">
                      <div
                        role="group"
                        aria-labelledby="min-payment-label"
                        className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-surface-subtle"
                      >
                        {MINIMUM_PAYMENT_MODES.map(([mode, label]) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={formData.minimum_payment_mode === mode}
                            onClick={() => setFormData({ ...formData, minimum_payment_mode: mode })}
                            className={`min-h-11 md:min-h-9 px-3 rounded-md text-base md:text-sm transition-colors cursor-pointer ${
                              formData.minimum_payment_mode === mode
                                ? "bg-accent-subtle text-accent-subtle font-semibold"
                                : "text-sub hover:text-main"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>

                      {formData.minimum_payment_mode === "PERCENT" && (
                        <div className="relative w-28 animate-in fade-in">
                          <NumberField
                            aria-label="Minimum payment, percent of balance"
                            step="any"
                            min="0.01"
                            max="100"
                            placeholder="3"
                            required
                            value={formData.minimum_payment_percent}
                            onValueChange={(v) =>
                              setFormData({ ...formData, minimum_payment_percent: v })
                            }
                            className={`${inputClass} pr-7 tabular-nums`}
                          />
                          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-sm text-sub pointer-events-none">
                            %
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="text-sm text-sub mt-2 leading-relaxed">
                      A line of credit has no term. The balance goes up and down as you draw and repay.
                      {estimatedMinimum > 0 && (
                        <>
                          {" "}At today&apos;s balance the minimum is about{" "}
                          <Money value={estimatedMinimum} suffix="per-month" className="text-main" />.
                        </>
                      )}
                    </p>
                  </div>
                </>
              )}

              {/* Term Loan / Mortgage Fields */}
              {isLoanAccount(formData.type) && !isRevolvingAccount(formData.type) && (() => {
                const freqMeta = paymentFrequencyMeta(formData.payment_frequency);
                const estPayment =
                  formData.monthly_payment === null && formAmortMonths > 0
                    ? (loanEstimate?.payment ?? null)
                    : null;
                const periodInterest =
                  (formData.interest_rate ?? 0) > 0 ? (loanEstimate?.first_period_interest ?? 0) : 0;
                const paymentTooLow =
                  formData.monthly_payment !== null &&
                  formData.monthly_payment > 0 &&
                  periodInterest > 0 &&
                  formData.monthly_payment <= periodInterest;
                const termStart = formData.term_start_date || formData.balance_as_of_date;
                const maturityPreview =
                  formData.term_length_months && termStart
                    ? addMonthsIso(termStart, formData.term_length_months)
                    : null;

                return (
                  <div className="space-y-4 pt-2 border-t border-subtle">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-main">Current term</span>
                      {editingAccount && (
                        <button
                          type="button"
                          onClick={() => {
                            const target = editingAccount;
                            closeModal();
                            setRenewingAccount(target);
                          }}
                          className="text-xs text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
                        >
                          Renewing? Start a new term
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="acc-rate" className={fieldLabel}>
                          Interest rate (APR %)
                        </label>
                        <NumberField
                          id="acc-rate"
                          step="0.01"
                          placeholder="4.5"
                          value={formData.interest_rate}
                          onValueChange={(v) => setFormData({ ...formData, interest_rate: v })}
                          className={`${inputClass} tabular-nums`}
                        />
                      </div>
                      <div>
                        <label htmlFor="acc-compounding" className={fieldLabel}>
                          Compounding
                        </label>
                        <select
                          id="acc-compounding"
                          value={formData.compounding}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              compounding: e.target.value as LoanCompounding,
                            })
                          }
                          className={selectClass}
                        >
                          <option value="SEMI_ANNUAL">Semi-annual (Canadian fixed)</option>
                          <option value="MONTHLY">Monthly (variable / US)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="acc-frequency" className={fieldLabel}>
                        Payment frequency
                      </label>
                      <select
                        id="acc-frequency"
                        value={formData.payment_frequency}
                        onChange={(e) =>
                          setFormData({
                            ...formData,
                            payment_frequency: e.target.value as PaymentFrequency,
                          })
                        }
                        className={selectClass}
                      >
                        {PAYMENT_FREQUENCIES.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <p className="text-xs text-sub mt-1">{freqMeta.hint}</p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="acc-payment" className={fieldLabel}>
                          {freqMeta.paymentLabel} (P&amp;I)
                        </label>
                        <NumberField
                          id="acc-payment"
                          step="0.01"
                          min="0.01"
                          placeholder={estPayment ? String(estPayment) : "Leave blank to calculate"}
                          value={formData.monthly_payment}
                          onValueChange={(v) => setFormData({ ...formData, monthly_payment: v })}
                          className={`${inputClass} tabular-nums`}
                        />
                        {estPayment !== null && estPayment > 0 && (
                          <p className="text-xs text-sub mt-1">
                            Estimated from remaining amortization: {formatMoney(estPayment)}
                          </p>
                        )}
                        {paymentTooLow && (
                          <p className="text-xs text-negative mt-1">
                            This payment doesn&rsquo;t cover one period&rsquo;s interest (~{formatMoney(periodInterest)}).
                          </p>
                        )}
                      </div>
                      {formData.type === "MORTGAGE" && (
                        <div>
                          <label htmlFor="acc-escrow" className={fieldLabel}>
                            Escrow per payment
                          </label>
                          <NumberField
                            id="acc-escrow"
                            step="10"
                            min="0"
                            placeholder="450"
                            value={formData.escrow_payment}
                            onValueChange={(v) => setFormData({ ...formData, escrow_payment: v })}
                            className={`${inputClass} tabular-nums`}
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="acc-term-start" className={fieldLabel}>
                          Term start date
                        </label>
                        <input
                          id="acc-term-start"
                          type="date"
                          value={formData.term_start_date}
                          onChange={(e) =>
                            setFormData({ ...formData, term_start_date: e.target.value })
                          }
                          className={`${inputClass} tabular-nums`}
                        />
                      </div>
                      <div>
                        <label htmlFor="acc-term-length" className={fieldLabel}>
                          Term length (months)
                        </label>
                        <NumberField
                          id="acc-term-length"
                          integer
                          min="1"
                          max="480"
                          placeholder="60"
                          value={formData.term_length_months}
                          onValueChange={(v) => setFormData({ ...formData, term_length_months: v })}
                          className={`${inputClass} tabular-nums`}
                        />
                        {maturityPreview && formData.term_length_months && (
                          <p className="text-xs text-sub mt-1">
                            {formatYearsMonths(formData.term_length_months)} · matures {formatDate(maturityPreview)}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <span id="acc-amort-label" className={fieldLabel}>Total remaining amortization</span>
                        <div role="group" aria-labelledby="acc-amort-label" className="grid grid-cols-2 gap-2">
                          <NumberField
                            integer
                            min="0"
                            max="40"
                            placeholder="Years"
                            aria-label="Remaining amortization years"
                            value={formData.amort_years}
                            onValueChange={(v) => setFormData({ ...formData, amort_years: v })}
                            className={`${inputClass} tabular-nums`}
                          />
                          <NumberField
                            integer
                            min="0"
                            max="11"
                            placeholder="Months"
                            aria-label="Remaining amortization months"
                            value={formData.amort_months}
                            onValueChange={(v) => setFormData({ ...formData, amort_months: v })}
                            className={`${inputClass} tabular-nums`}
                          />
                        </div>
                        <p className="text-xs text-sub mt-1">
                          Total time left until paid off as of the balance date. Optional when payment is entered.
                        </p>
                      </div>
                      <div>
                        <label htmlFor="acc-next-payment" className={fieldLabel}>
                          Next payment date (optional)
                        </label>
                        <input
                          id="acc-next-payment"
                          type="date"
                          value={formData.next_payment_date}
                          onChange={(e) =>
                            setFormData({ ...formData, next_payment_date: e.target.value })
                          }
                          className={`${inputClass} tabular-nums`}
                        />
                        <p className="text-xs text-sub mt-1">
                          Aligns schedule &amp; cash-flow dates to your real debit day.
                        </p>
                      </div>
                    </div>

                    <details className="pt-1">
                      <summary className="text-xs text-sub cursor-pointer hover:text-main select-none">
                        Original loan (optional)
                      </summary>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-3">
                        <div>
                          <label htmlFor="acc-orig-principal" className={fieldLabel}>
                            Original principal
                          </label>
                          <NumberField
                            id="acc-orig-principal"
                            step="1000"
                            placeholder="350000"
                            value={formData.loan_original_principal}
                            onValueChange={(v) =>
                              setFormData({ ...formData, loan_original_principal: v })
                            }
                            className={`${inputClass} tabular-nums`}
                          />
                        </div>
                        <div>
                          <label htmlFor="acc-orig-date" className={fieldLabel}>
                            Origination date
                          </label>
                          <input
                            id="acc-orig-date"
                            type="date"
                            value={formData.loan_origination_date}
                            onChange={(e) =>
                              setFormData({ ...formData, loan_origination_date: e.target.value })
                            }
                            className={`${inputClass} tabular-nums`}
                          />
                        </div>
                      </div>
                    </details>
                  </div>
                );
              })()}
            </div>

          </form>
          {editingAccount && hasPastValues(editingAccount.type) && (
            <PastValuesSection
              key={editingAccount.id}
              account={editingAccount}
              canEdit={canEdit}
              onChanged={handlePastValuesChanged}
            />
          )}
        </Dialog>
      )}

      {/* Form Icon & Color Picker Modal */}
      {isIconPickerOpen && (
        <AccountIconPickerModal
          isOpen={isIconPickerOpen}
          onClose={() => setIsIconPickerOpen(false)}
          accountType={formData.type}
          accountName={formData.name}
          institution={formData.institution}
          balance={formData.current_balance ?? 0}
          currentIcon={formData.icon}
          currentColor={formData.color}
          onSave={(icon, color) => {
            setFormData((prev) => ({ ...prev, icon, color }));
          }}
        />
      )}

      {/* Direct Card Icon & Color Customizer Modal */}
      {directCustomizingAccount && (
        <AccountIconPickerModal
          isOpen={!!directCustomizingAccount}
          onClose={() => setDirectCustomizingAccount(null)}
          accountType={directCustomizingAccount.type}
          accountName={directCustomizingAccount.name}
          institution={directCustomizingAccount.institution ?? undefined}
          balance={directCustomizingAccount.current_balance}
          currentIcon={directCustomizingAccount.icon}
          currentColor={directCustomizingAccount.color}
          onSave={handleDirectGlyphSave}
        />
      )}

      {/* Phone: a card's details and actions */}
      {sheetAccount && (
        <ActionSheet
          open
          onClose={() => setSheetAccount(null)}
          title={sheetAccount.name}
          subtitle={[
            sheetAccount.institution || getAccountTypeMeta(sheetAccount.type).shortName,
            sheetAccount.account_number_mask ? `··${sheetAccount.account_number_mask}` : "",
          ]
            .filter(Boolean)
            .join(" ")}
          actions={[
            { label: "Canadian rules", icon: Info, onSelect: () => setRuleModalType(sheetAccount.type) },
            ...(canEdit && canReconcile(sheetAccount)
              ? ([
                  {
                    label: "Reconcile",
                    icon: ListChecks,
                    onSelect: () => navigate("ledger", { section: "reconcile", account: sheetAccount.id }),
                  },
                ] satisfies SheetAction[])
              : []),
            ...(canEdit
              ? ([
                  { label: "Change icon and colour", icon: Palette, onSelect: () => setDirectCustomizingAccount(sheetAccount) },
                  { label: "Edit account", icon: Edit2, onSelect: () => handleOpenEdit(sheetAccount) },
                  { label: "Close account", icon: Archive, onSelect: () => setClosingAccount(sheetAccount) },
                ] satisfies SheetAction[])
              : []),
          ]}
        />
      )}

      {/* Canadian Rules & Regulations Modal */}
      {ruleModalType && (
        <CanadianRulesModal
          accountType={ruleModalType}
          isOpen={!!ruleModalType}
          onClose={() => setRuleModalType(null)}
        />
      )}

      {/* Renew Loan Term Modal */}
      {renewingAccount && (
        <RenewTermModal
          isOpen={!!renewingAccount}
          onClose={() => setRenewingAccount(null)}
          account={renewingAccount}
          onSaved={onAccountsModified}
        />
      )}
    </div>
  );
};
