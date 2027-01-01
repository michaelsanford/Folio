import type { CategoryColor, CategoryIcon } from "../constants/categoryStyle";

import type { AvatarChoice } from "../utils/avatarPref";
import type { NavTab } from "../utils/route";

export type AccountType =
  // Banking / Cash
  | "CHECKING"
  | "SAVINGS"
  | "HISA"
  | "CASH"
  // Registered Accounts (Canada)
  | "TFSA"
  | "RRSP"
  | "FHSA"
  | "RESP"
  | "RDSP"
  | "RRIF"
  | "LIRA"
  | "LIF"
  | "IPP"
  // Non-Registered Investments
  | "INVESTMENT"
  | "NON_REGISTERED"
  | "CRYPTO"
  // Credit & Debt / Liabilities
  | "CREDIT_CARD"
  | "LINE_OF_CREDIT"
  | "MORTGAGE"
  | "VEHICLE_LOAN"
  | "STUDENT_LOAN"
  | "PERSONAL_LOAN"
  | "OTHER_LIABILITY"
  // Real & Other Assets
  | "REAL_ESTATE"
  | "VEHICLE_ASSET"
  | "OTHER_ASSET";

export interface Account extends Attributed {
  id: string;
  name: string;
  type: AccountType;
  institution?: string | null;
  account_number_mask?: string | null;
  icon?: string | null;
  color?: string | null;
  currency: string;
  current_balance: number;
  /** The date the entered balance is for; later transactions move it. */
  balance_anchor_date?: string | null;
  credit_limit?: number;
  /** Credit cards: day of the month the payment is due (1-31). */
  payment_due_day?: number | null;
  interest_rate?: number;
  loan_origination_date?: string | null;
  loan_term_months?: number | null;
  loan_original_principal?: number | null;
  monthly_payment?: number | null;
  escrow_payment?: number;
  /** Term loans: how often they're paid. `monthly_payment` and `escrow_payment` are per payment. */
  payment_frequency?: PaymentFrequency | null;
  compounding?: LoanCompounding;
  current_term?: LoanTerm | null;
  terms?: LoanTerm[];
  /** Revolving lines only: minimum payment as % of balance; null = interest-only. */
  minimum_payment_percent?: number | null;
  /** Household members who own it (one or more; none means shared). */
  owner_member_ids?: string[];
  owner_names?: string[];
  /** Missing means HOUSEHOLD. */
  visibility?: AccountVisibility;
  /** Someone else's "totals only" account: name, details and transactions withheld. */
  redacted?: boolean;
  is_active: boolean;
  /** The day it was closed; missing for one switched off before accounts could be closed. */
  closed_on?: string | null;
  created_at: string;
  updated_at: string;
}

/** Who may see an account: everyone, totals only, or its owners only. */
export type AccountVisibility = "HOUSEHOLD" | "TOTALS" | "PRIVATE";

/** How often a term loan is paid. Accelerated ones split the monthly payment in 2 or 4. */
export type PaymentFrequency =
  | "MONTHLY"
  | "SEMI_MONTHLY"
  | "BIWEEKLY"
  | "ACCELERATED_BIWEEKLY"
  | "WEEKLY"
  | "ACCELERATED_WEEKLY";

export type LoanCompounding = "MONTHLY" | "SEMI_ANNUAL";

export type PrepaymentType = "LUMP_SUM" | "ANNUAL_LUMP_SUM" | "RECURRING_EXTRA";

export interface LoanTerm {
  id: string;
  account_id: string;
  start_date: string;
  balance_as_of_date: string;
  balance_as_of: number;
  next_payment_date?: string | null;
  interest_rate: number;
  compounding?: LoanCompounding | null;
  payment_frequency: PaymentFrequency;
  payment?: number | null;
  escrow?: number | null;
  term_months: number;
  amortization_months?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LoanTermInput {
  start_date?: string | null;
  balance_as_of_date: string;
  balance_as_of: number;
  next_payment_date?: string | null;
  interest_rate: number;
  compounding?: LoanCompounding | null;
  payment_frequency?: PaymentFrequency;
  payment?: number | null;
  escrow?: number | null;
  term_months: number;
  amortization_months?: number | null;
  update_account_balance?: boolean;
}

export interface LoanRenewalDraft {
  start_date: string;
  balance_as_of_date: string;
  balance_as_of: number;
  next_payment_date?: string | null;
  interest_rate: number;
  compounding: LoanCompounding;
  payment_frequency: PaymentFrequency;
  payment?: number | null;
  escrow?: number | null;
  term_months: number;
  amortization_months?: number | null;
}

export interface LoanTermSummary {
  id: string;
  start_date: string;
  maturity_date: string;
  balance_as_of_date: string;
  balance_as_of: number;
  interest_rate: number;
  compounding: LoanCompounding;
  payment_frequency: PaymentFrequency;
  payment: number;
  escrow: number;
  term_months: number;
  amortization_months?: number | null;
  interest_in_term: number;
}

export interface LoanPrepayment {
  id: string;
  account_id: string;
  type: PrepaymentType;
  amount: number;
  effective_date: string;
  end_date?: string | null;
  note?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LoanPrepaymentInput {
  type: PrepaymentType;
  amount: number;
  effective_date: string;
  end_date?: string | null;
  note?: string | null;
}

/** What a home, vehicle or other asset was worth on a date. */
export interface AccountValuation {
  /** Can be null for the current value, which is the account's own balance. */
  id: string | null;
  as_of_date: string;
  value: number;
  note: string | null;
  is_current: boolean;
}

export interface AccountValuationInput {
  as_of_date: string;
  value: number;
  note?: string | null;
}

export type CategoryType = "INCOME" | "EXPENSE" | "TRANSFER";

/** Flat: no subcategories. Colour and icon come from constants/categoryStyle. */
export interface Category {
  id: string;
  name: string;
  slug: string;
  icon: CategoryIcon;
  color: CategoryColor;
  type: CategoryType;
  is_budgeted: boolean;
  is_rollover: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

/** What uses a category, as far as the person can see. */
export interface CategoryUsage {
  transactions: number;
  categorization_rules: number;
  budget_lines: number;
  bills: number;
  goals: number;
  blocked_by_closed_year: number | null;
  built_in: boolean;
  /** What the counts leave out; always sent. */
  note: string;
}

export interface MergeCategorySummary {
  id: string;
  name: string;
  is_budgeted: boolean;
  is_rollover: boolean;
}

export interface CategoryMergePreview extends CategoryUsage {
  source: MergeCategorySummary;
  target: MergeCategorySummary;
  /** Months where both have a budget line, so the amounts are added. */
  budget_lines_combined: number;
}

export type TransactionStatus = "PENDING" | "CLEARED" | "RECONCILED";

export interface TransactionSplit {
  id?: string;
  category_id?: string | null;
  amount: number;
  memo?: string | null;
  category?: Category;
}

export interface TagRef {
  id: string;
  name: string;
  color: string | null;
}

export interface Tag extends TagRef {
  /** Only the transactions this person can see. */
  transaction_count: number;
}

export interface Receipt {
  id: string;
  transaction_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
  /** Null or missing: reading hasn't been tried. */
  read_status?: "read" | "failed" | null;
  /** What the receipt says, null when in doubt. */
  read_total_cents?: number | null;
  read_date?: string | null;
  read_gst_cents?: number | null;
  read_hst_cents?: number | null;
  read_provincial_cents?: number | null;
  read_provincial_kind?: "QST" | "PST" | null;
  /** One figure printed for several taxes. */
  read_tax_cents?: number | null;
}

/** A category the household's own rules find in a receipt's text. */
export interface ReceiptSuggestion {
  receipt_id: string;
  category_id: string;
  category_name: string;
}

/** One receipt file in a backup; `path` is its place in the archive. */
export interface BackupReceipt {
  id: string;
  filename: string;
  path: string;
  sha256: string;
  size_bytes: number;
}

export interface Transaction extends Attributed {
  id: string;
  tags?: TagRef[];
  receipt_count?: number;
  account_id: string;
  transfer_transaction_id?: string | null;
  statement_file_id?: string | null;
  transaction_date: string;
  posted_date?: string | null;
  raw_payee: string;
  normalized_payee?: string | null;
  amount: number;
  currency: string;
  import_hash?: string | null;
  status: TransactionStatus;
  notes?: string | null;
  assigned_member_id?: string | null;
  created_at: string;
  updated_at: string;
  splits: TransactionSplit[];
}

/** The body of POST /transactions (TransactionCreate on the server). */
export interface TransactionCreateInput {
  account_id: string;
  transaction_date: string;
  posted_date?: string | null;
  raw_payee: string;
  normalized_payee?: string | null;
  amount: number;
  currency?: string;
  status?: TransactionStatus;
  notes?: string | null;
  assigned_member_id?: string | null;
  /** Must add up to ``amount``; leave out for one uncategorized split. */
  splits?: { category_id: string | null; amount: number; memo?: string | null }[];
  tag_ids?: string[];
}

export type ClassificationTier = "EXPLICIT_RULE" | "USER_HISTORY" | "HEURISTIC" | "BEDROCK_AI" | "UNCLASSIFIED";

export interface ClassificationResult {
  matched: boolean;
  category_id?: string | null;
  category_name?: string | null;
  category_color?: string | null;
  normalized_payee: string;
  confidence: number;
  tier: ClassificationTier;
  reason: string;
  rule_id?: string | null;
}

export interface ClassificationStatus {
  bedrock_enabled: boolean;
  bedrock_model_id: string;
  bedrock_region: string;
  confidence_threshold: number;
  rules_count: number;
  historical_matches_available: boolean;
}

export interface AutoClassifyResult {
  classified_count: number;
  remaining_count: number;
  total_uncategorized?: number;
  updated_count?: number;
  dry_run?: boolean;
}

export interface TransactionListResponse {
  total: number;
  items: Transaction[];
  page: number;
  page_size: number;
}

export interface CategorizationRule {
  id: string;
  category_id: string;
  priority: number;
  pattern_type: RulePatternType;
  pattern: string;
  min_amount?: number | null;
  max_amount?: number | null;
  target_account_id?: string | null;
  normalized_payee_override?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  category?: Category;
}

export type RulePatternType = "EXACT" | "CONTAINS" | "REGEX" | "STARTS_WITH";

export interface BudgetItem {
  id?: string;
  budget_id?: string;
  category_id: string;
  planned_amount: number;
  actual_amount: number;
  remaining_amount: number;
  rollover_amount?: number;
  available_amount?: number;
  category?: Category;
}

export interface Budget {
  id: string;
  year: number;
  month: number;
  total_income_target: number;
  total_expense_target: number;
  total_actual_income: number;
  total_actual_expense: number;
  notes?: string | null;
  items: BudgetItem[];
  /** Set when the month is unsaved and shows an earlier month's targets. */
  carried_from_year?: number | null;
  carried_from_month?: number | null;
  /** Currencies left out of the actuals because no exchange rate is known yet. */
  unconverted_currencies?: string[];
}

export interface DetectedAccountPreview {
  source_account_key: string;
  suggested_name: string;
  suggested_type: AccountType;
  institution?: string | null;
  account_number_mask?: string | null;
  currency: string;
  raw_account_type?: string | null;
  matched_account_id?: string | null;
  matched_account_name?: string | null;
  /** A closed account this looks like, when no open one matches. */
  closed_account_id?: string | null;
  closed_account_name?: string | null;
  transaction_count: number;
  new_count: number;
  duplicates_count: number;
  possible_duplicates_count?: number;
}

export interface ParsedTransactionItem {
  transaction_date: string;
  raw_payee: string;
  normalized_payee: string;
  amount: number;
  currency: string;
  suggested_category_id?: string | null;
  suggested_category_name?: string | null;
  suggested_category_color?: string | null;
  is_duplicate: boolean;
  is_possible_duplicate?: boolean;
  possible_duplicate_payee?: string | null;
  /** Dated in a closed year: the import skips it. */
  in_closed_period?: boolean;
  import_hash: string;
  /** Which repeat of an identical row this is; sent back on import. Absent when the bank gave the row an id. */
  duplicate_ordinal?: number | null;
  /** How freely this row can pair as a transfer (see `mayPair`). */
  transfer_pairing?: "ANY" | "PAYMENT" | "LOAN";
  /** Set in the browser: identifies the row while files are added to the review. */
  row_id?: string;
  notes?: string | null;
  source_account_key?: string | null;
  account_id?: string | null;
  account_label?: string | null;
  statement_file_id?: string | null;
  source_filename?: string | null;
  potential_transfer_account_id?: string | null;
  potential_transfer_account_name?: string | null;
  confidence_score: number;
  classification_tier?: ClassificationTier;
  classification_reason?: string;
}

export type HoldingStatus = "NEW" | "CHANGED" | "UNCHANGED";

/** One position in a holdings export, compared with what the account holds now. */
export interface HoldingsPositionPreview {
  symbol: string;
  name?: string | null;
  asset_class: string;
  currency: string;
  /** Decimal as a string. */
  quantity: string;
  /** In `currency`, as the file has them. */
  book_cost: number;
  market_value: number;
  last_price?: number | null;
  previous_close?: number | null;
  status: HoldingStatus;
  current_quantity?: string | null;
  current_book_cost?: number | null;
}

export interface HoldingsCashLine {
  currency: string;
  amount: number;
  rate_to_cad: number;
  rate_to_account: number;
  amount_in_account_currency: number;
}

/** Held in the account but not in the file; removed only when ticked. */
export interface HoldingsMissingPosition {
  holding_id: string;
  symbol: string;
  name?: string | null;
  quantity: string;
  market_value: number;
}

export interface HoldingsComparison {
  account_id?: string | null;
  account_currency: string;
  positions: HoldingsPositionPreview[];
  cash: HoldingsCashLine[];
  cash_total: number;
  missing: HoldingsMissingPosition[];
  /** What Folio will value the account at. */
  import_total: number;
  /** The broker's own total, when the file has one. */
  file_total?: number | null;
  /** Currencies without an exchange rate: not in the total, and the import is refused. */
  missing_rates?: string[];
}

export interface HoldingsImportPreview extends HoldingsComparison {
  account: DetectedAccountPreview;
  as_of_date: string;
}

export interface HoldingsCommitPosition {
  symbol: string;
  name?: string | null;
  asset_class: string;
  currency: string;
  quantity: string;
  book_cost: number;
  last_price?: number | null;
  previous_close?: number | null;
  market_value?: number | null;
}

export interface HoldingsCommitResponse {
  account_id: string;
  account_name: string;
  account_type: AccountType;
  created: boolean;
  added_count: number;
  updated_count: number;
  unchanged_count: number;
  removed_count: number;
  cash_total: number;
  new_account_balance: number;
}

export interface IngestionPreviewResponse {
  /** HOLDINGS: a broker holdings export, described by `holdings`. */
  kind?: "TRANSACTIONS" | "HOLDINGS";
  holdings?: HoldingsImportPreview | null;
  file_id?: string | null;
  /** Set in the browser: identifies this upload, even of a file seen before. */
  client_key?: string;
  /** Set in the browser: the account it goes into changed since it was read. */
  needs_compare?: boolean;
  filename: string;
  file_type: string;
  account_id?: string | null;
  is_multi_account?: boolean;
  detected_accounts?: DetectedAccountPreview[];
  total_parsed: number;
  duplicates_count: number;
  possible_duplicates_count?: number;
  new_count: number;
  items: ParsedTransactionItem[];
  /** Rows skipped because a value (usually the date) could not be read. */
  row_errors?: ParsedRowError[];
}

export interface ParsedRowError {
  row_number?: number | null;
  field: string;
  value?: string | null;
  message: string;
  source_filename?: string | null;
}

export interface IngestionAccountResolution {
  source_account_key: string;
  existing_account_id?: string | null;
  /** UUID for a new account; repeating it finds the account made the first time. */
  client_account_id?: string;
  name?: string;
  type: AccountType;
  institution?: string | null;
  account_number_mask?: string | null;
  currency: string;
}

export interface CommittedAccountSummary {
  account_id: string;
  account_name: string;
  account_type: AccountType;
  created: boolean;
  committed_count: number;
  new_account_balance: number;
  source_account_key?: string | null;
}

export interface IngestionCommitResponse {
  committed_count: number;
  account_id?: string | null;
  new_account_balance: number;
  accounts_created_count: number;
  accounts: CommittedAccountSummary[];
  transfers_linked_count: number;
  /** Rows dated in a closed year, left out. */
  skipped_closed_count?: number;
  /** Rows already in the account, left out. */
  skipped_duplicate_count?: number;
}

export interface AmortizationScheduleRow {
  period: number;
  payment_date: string;
  payment: number;
  principal: number;
  interest: number;
  escrow: number;
  total_payment: number;
  remaining_balance: number;
  row_type?: "PAYMENT" | "LUMP_SUM";
  extra_principal?: number;
  term_id?: string | null;
  note?: string | null;
}

export interface AmortizationScheduleResponse {
  account_id: string;
  account_name: string;
  /** Null for a revolving line of credit, which has no original principal. */
  original_principal: number | null;
  current_balance: number;
  interest_rate: number;
  compounding?: LoanCompounding;
  /** Null for a revolving line of credit, which has no maturity. */
  loan_term_months: number | null;
  /** Principal and interest per payment, at `payment_frequency`. */
  payment: number;
  payment_frequency: PaymentFrequency;
  payments_per_year: number;
  /** `payment` as a monthly figure. */
  monthly_payment: number;
  /** Escrow per payment. */
  escrow_payment: number;
  total_interest: number;
  total_cost: number;
  payoff_date: string | null;
  schedule: AmortizationScheduleRow[];
  is_revolving?: boolean;
  minimum_payment_percent?: number | null;
  today_balance?: number | null;
  balance_as_of_date?: string | null;
  balance_as_of?: number | null;
  term_start_date?: string | null;
  term_maturity_date?: string | null;
  remaining_interest?: number;
  remaining_payments?: number;
  total_prepayments?: number;
  baseline_payoff_date?: string | null;
  interest_saved_by_prepayments?: number;
  months_saved_by_prepayments?: number;
  negative_amortization?: boolean;
  terms?: LoanTermSummary[];
  prepayments?: LoanPrepayment[];
}

export interface LoanSplitSuggestion {
  principal_amount: number;
  interest_amount: number;
  escrow_amount: number;
  principal_category_id?: string | null;
  interest_category_id?: string | null;
  escrow_category_id?: string | null;
}

/** One month-end. The three figures are null together when no balance is known for that month. */
export interface NetWorthPoint {
  date: string;
  assets: number | null;
  liabilities: number | null;
  net_worth: number | null;
}

export interface NetWorthChange {
  amount: number;
  /** Accounts with no known balance last month, so not in the amount. */
  left_out_account_ids: string[];
}

export interface CategorySpendPoint {
  category_id: string;
  category_name: string;
  category_color: string;
  category_icon?: string | null;
  amount: number;
  percentage: number;
}

export interface CashFlowSummary {
  total_income: number;
  total_expenses: number;
  net_savings: number;
  savings_rate: number;
  previous?: PreviousCashFlow | null;
}

/** The month before, over the same days; the whole month once this one is over. */
export interface PreviousCashFlow {
  start: string;
  end: string;
  /** False when that period has no income or spending at all. */
  has_records: boolean;
  total_income: number;
  total_expenses: number;
  net_savings: number;
}

export type AgeGroup = "under_35" | "35_44" | "45_54" | "55_64" | "65_plus";
export type FamilyType = "family" | "person";
export type ComparisonRegion =
  | "CA" | "NL" | "PE" | "NS" | "NB" | "QC" | "ON" | "MB" | "SK" | "AB" | "BC"
  | "QUEBEC_CITY" | "MONTREAL" | "OTTAWA_GATINEAU" | "TORONTO" | "WINNIPEG" | "CALGARY" | "EDMONTON" | "VANCOUVER";

export interface ComparisonSource {
  name: string;
  period: string;
  url: string;
}

export interface ComparisonRow {
  key: "net_worth" | "home" | "mortgage" | "rrsp" | "tfsa" | "cash";
  yours: number;
  /** Median among the group's families that have one; null when not published. */
  typical: number | null;
  holders_percentage: number | null;
  less_reliable: boolean;
}

export interface ComparisonMeasure {
  yours: number | null;
  typical: number;
  source: ComparisonSource;
}

/** How the household compares with typical Canadian families. */
export interface ComparisonResponse {
  age_group: AgeGroup;
  region: ComparisonRegion;
  family_type: FamilyType;
  source: ComparisonSource;
  rows: ComparisonRow[];
  next_age_group: AgeGroup | null;
  next_typical_net_worth: number | null;
  debt_share: ComparisonMeasure;
  saving_rate: ComparisonMeasure;
  /** Complete months with records that the saving rate covers (up to 12). */
  saving_rate_months: number;
  /** Months of average spending the household's cash covers. */
  cash_months: number | null;
  untracked: Array<"vehicle" | "vehicle_loan">;
  /** Some accounts are only visible as totals: the single rows leave them out. */
  partial: boolean;
  unconverted_currencies: string[];
}

export interface SankeyNode {
  name: string;
}

export interface SankeyLink {
  source: number;
  target: number;
  value: number;
}

export interface SankeyData {
  nodes: SankeyNode[];
  links: SankeyLink[];
}

export interface DashboardAnalyticsResponse {
  current_net_worth: number;
  total_assets: number;
  total_liabilities: number;
  monthly_cash_flow: CashFlowSummary;
  net_worth_history: NetWorthPoint[];
  /** Since last month's end, over the accounts known then; null when there is nothing to compare with. */
  net_worth_change?: NetWorthChange | null;
  /** Accounts left out of at least one plotted month because their balance then is unknown. */
  net_worth_missing_account_ids?: string[];
  /** Assets whose past values are drawn as a straight line between the values entered. */
  net_worth_estimated_account_ids?: string[];
  category_spending: CategorySpendPoint[];
  sankey: SankeyData;
  /** Currencies left out of the totals because no exchange rate is known yet. */
  unconverted_currencies?: string[];
}

export interface ServerLimits {
  /** Largest statement upload the server accepts, in megabytes. */
  max_upload_mb: number;
  /** Receipts that are pictures can be made searchable. */
  reads_photos?: boolean;
}

/** `GET /api/bootstrap`: everything the shell needs on first load, in one round trip. */
export interface BootstrapResponse {
  accounts: Account[];
  categories: Category[];
  analytics: DashboardAnalyticsResponse;
  household_members: HouseholdMember[];
  limits: ServerLimits;
  /** The signed-in person (absent from older servers). */
  me?: Me;
  /** Everyone who has had a sign-in, to name `created_by` / `updated_by`. */
  people?: PersonSummary[];
  /** Transactions dated up to Dec 31 of this year are locked (a closed year). */
  closed_through_year?: number | null;
  /** Whether the backend exposes the remote MCP / OAuth 2.1 endpoints. */
  mcp_enabled?: boolean;
  /** The caller's saved appearance settings (== GET /api/me/preferences). */
  preferences?: PreferencesResponse;
  /** Household currency per unit of each currency; one without a known rate is absent. */
  fx_rates?: FxRates;
  /** Whether this person may load the demo data (an owner, outside production). */
  demo_data_available?: boolean;
}

export type FxRates = Record<string, number>;

/** A row of `GET /api/periods`. */
export interface YearClosure {
  year: number;
  closed_through: string;
  closed_at: string;
  closed_by_name?: string | null;
  is_active: boolean;
  reopened_at?: string | null;
  archive_available: boolean;
  archive_bytes?: number | null;
  archive_sha256?: string | null;
  row_counts?: Record<string, number> | null;
}

export interface PeriodsResponse {
  closed_through_year: number | null;
  closures: YearClosure[];
  closable_years: number[];
}

export type PersonRole = "OWNER" | "MEMBER" | "VIEWER";
export type PersonStatus = "INVITED" | "ACTIVE" | "DISABLED";

/** `GET /api/people/me`. */
export interface Me {
  user_key: string;
  email?: string | null;
  display_name?: string | null;
  role: PersonRole;
  member_id?: string | null;
  can_edit: boolean;
  is_owner: boolean;
  /** False with a single passphrase: there is nobody to invite. */
  can_manage_people: boolean;
  /** No name and no household member yet: ask once who they are. */
  needs_welcome?: boolean;
  /** Several people sign in, so accounts can be hidden from each other. */
  shared_household?: boolean;
}

export type Relationship = "Self" | "Partner" | "Dependent" | "Roommate" | "Other";

/** `POST /api/people/add`: a member, and optionally their sign-in. */
export interface PersonAdd {
  name: string;
  relationship: Relationship;
  color?: string | null;
  access: "invite" | "none";
  email?: string | null;
  role?: PersonRole | null;
}

export interface PersonAddResponse {
  member_id: string;
  member_name: string;
  person?: Person | null;
}

export interface PersonSummary {
  user_key: string;
  name: string;
  member_id?: string | null;
}

/** A row of `GET /api/people`. */
export interface Person {
  user_key: string;
  email?: string | null;
  display_name?: string | null;
  role: PersonRole;
  status: PersonStatus;
  member_id?: string | null;
  member_name?: string | null;
  invited_by_name?: string | null;
  created_at: string;
  last_sign_in_at?: string | null;
  is_me: boolean;
}

export interface PeopleListResponse {
  people: Person[];
  can_manage_people: boolean;
}

/** Who added and last changed a row (user keys). */
export interface Attributed {
  created_by?: string | null;
  updated_by?: string | null;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  auth_required: boolean;
  auth_mode: "cognito" | "master_password" | "unconfigured";
  cognito_enabled: boolean;
  mcp_enabled?: boolean;
}

export interface OAuthAuthorizeContext {
  client_id: string;
  client_name: string;
  is_cimd: boolean;
  redirect_uri: string;
  redirect_host: string;
  requested_scopes: string[];
  can_grant_write: boolean;
  resource: string;
  state?: string | null;
  user_label: string;
  user_role: PersonRole;
}

export interface OAuthAuthorizeDecisionPayload {
  approved: boolean;
  response_type: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  granted_scopes: string[];
  resource?: string | null;
  state?: string | null;
}

export interface McpTokenInfo {
  id: string;
  label: string;
  token_prefix: string;
  scopes: string[];
  created_at: string;
  expires_at?: string | null;
  last_used_at?: string | null;
}

export interface McpTokenCreateResponse extends McpTokenInfo {
  token: string;
}

export interface McpGrantInfo {
  family_id: string;
  client_id?: string | null;
  client_name: string;
  scopes: string[];
  created_at: string;
  last_used_at?: string | null;
}

export interface McpAccessResponse {
  grants: McpGrantInfo[];
  tokens: McpTokenInfo[];
}

export interface CognitoConfigResponse {
  enabled: boolean;
  user_pool_id: string;
  client_id: string;
  region: string;
}

export type CognitoChallengeType =
  | "NEW_PASSWORD_REQUIRED"
  | "MFA_SETUP"
  | "SOFTWARE_TOKEN_MFA";

export interface CognitoAuthResponse {
  status: "authenticated" | "challenge";
  challenge?: CognitoChallengeType | null;
  session?: string | null;
  username?: string | null;
  message?: string | null;
  totp_secret?: string | null;
  otpauth_uri?: string | null;
  qr_data_uri?: string | null;
}

export interface CognitoPasskeyBeginResponse {
  session: string;
  username: string;
  options: Record<string, unknown>;
}

export interface PasskeyInfo {
  credential_id: string;
  friendly_name: string;
  relying_party_id?: string | null;
  authenticator_attachment?: string | null;
  transports: string[];
  created_at?: string | null;
}

export interface PasskeyListResponse {
  enabled: boolean;
  passkeys: PasskeyInfo[];
}

export interface PasskeyRegisterBeginResponse {
  options: Record<string, unknown>;
}


// ---------------------------------------------------------------- Investments

export type AssetClass =
  | "EQUITY"
  | "ETF"
  | "MUTUAL_FUND"
  | "FIXED_INCOME"
  | "CASH"
  | "CRYPTO"
  | "OTHER";

export type InvestmentActivityType =
  | "BUY"
  | "SELL"
  | "DIVIDEND"
  | "CONTRIBUTION"
  | "WITHDRAWAL"
  | "FEE";

export interface HoldingValuation {
  holding_id: string;
  security_id: string;
  symbol: string;
  name?: string | null;
  asset_class: string;
  quantity: string;
  cost_basis: number;
  market_value: number;
  unrealized_gain: number;
  unrealized_gain_pct: number;
  /** Per unit, in `price_currency`; every other amount is in the account's currency. */
  price?: number | null;
  price_currency?: string | null;
  /** The price's currency, when there is no exchange rate to value it with. */
  missing_rate?: string | null;
  price_as_of?: string | null;
  /** False without a price or a rate for it; the value shown falls back to cost. */
  is_priced: boolean;
  /** MANUAL, or the delayed source: YAHOO or TMX. */
  price_source?: QuoteSource | null;
  /** Trading session of an automated price. */
  price_session?: QuoteSession | null;
  /** Market time of the price (ISO). */
  price_quoted_at?: string | null;
  /** The day's reference price, and the change from it, in `price_currency`. */
  previous_close?: number | null;
  day_change?: number | null;
  day_change_pct?: number | null;
  /** The exchange listing quotes come from (XEQT.TO for a typed XEQT). */
  quote_symbol?: string | null;
}

/** IMPORT: the last price in an imported holdings export. */
export type QuoteSource = "MANUAL" | "YAHOO" | "TMX" | "IMPORT";
export type QuoteSession = "PRE" | "REGULAR" | "POST";

/** One recorded investment activity. `amount` is signed: money into the account is positive. */
export interface InvestmentActivity {
  id: string;
  account_id: string;
  account_name?: string | null;
  type: InvestmentActivityType;
  trade_date: string;
  symbol?: string | null;
  name?: string | null;
  /** Decimal as a string. */
  quantity?: string | null;
  amount: number;
  fee: number;
  notes?: string | null;
  /** It moved the account's cash, by `amount` less `fee`. */
  affects_cash: boolean;
  /** A sale whose units are out of the position. */
  reduces_holding: boolean;
  /** A purchase that added its own units, which go if it is deleted. */
  adds_holding: boolean;
}

/** `PUT /investments/activities/{id}`: fields left out stay as they are. */
export interface InvestmentActivityChanges {
  trade_date?: string;
  quantity?: string;
  amount?: string;
  fee?: string;
  notes?: string | null;
  affects_cash?: boolean;
}

/** `POST /investments/quotes/fetch-automated`. */
export interface QuoteRefreshResponse {
  updated_count: number;
  failed_count: number;
  quotes: {
    symbol: string;
    listing: string;
    price: number;
    currency: string;
    as_of_date: string;
    source: QuoteSource;
    session: QuoteSession;
    quoted_at: string | null;
    previous_close: number | null;
  }[];
  failed_symbols: string[];
  failures: { symbol: string; reason: string }[];
  usdcad_fx_rate: number | null;
  accounts_revalued: number;
  skipped_count: number;
  skipped_symbols: string[];
  skipped_closed: string[];
  skipped_recent: string[];
  skipped_manual: string[];
  timed_out: boolean;
  refreshed_at: string | null;
}

/** `GET /investments/symbol-lookup`: what a typed symbol resolves to. */
export interface SymbolLookupResponse {
  query: string;
  found: boolean;
  listing?: string | null;
  name?: string | null;
  exchange?: string | null;
  currency?: string | null;
  price?: number | null;
  source?: QuoteSource | null;
  session?: QuoteSession | null;
  reason?: string | null;
}

export interface PeriodReturn {
  money_weighted: number | null;
  time_weighted: number | null;
}

export interface PerformanceResponse {
  account_id: string;
  as_of: string;
  market_value: number;
  cost_basis: number;
  unrealized_gain: number;
  contributions: number;
  withdrawals: number;
  net_invested: number;
  /** What `net_invested` counts: recorded contributions, those plus unfunded purchases, or what the holdings cost. */
  net_invested_basis?: "RECORDED" | "WITH_PURCHASES" | "COST";
  market_growth: number;
  holdings: HoldingValuation[];
  returns: Record<string, PeriodReturn>;
  /** Purchases no recorded money covers, counted in the returns as money put in that day. */
  implied_contributions?: number;
  unpriced_holdings: string[];
  /** The account keeps a cash position, even one at zero (not listed). */
  has_cash_position?: boolean;
}

/** One month-end value of the account's current positions. */
export interface ReturnHistoryPoint {
  month: string;
  value: number;
  /** Fractional monthly return (0.012 = 1.2%); null for the first month. */
  return_pct: number | null;
}

/** `GET /investments/return-history`: the inputs for projecting an account forward. */
export interface ReturnHistoryResponse {
  account_id: string;
  as_of: string;
  points: ReturnHistoryPoint[];
  months_of_history: number;
  /** Null until there are enough months to estimate them. */
  mean_monthly_log_return: number | null;
  stdev_monthly_log_return: number | null;
  annualized_return: number | null;
  annualized_volatility: number | null;
  average_monthly_contribution: number;
}

export interface PriceQuote {
  id: string;
  security_id: string;
  symbol: string;
  as_of_date: string;
  price: number;
  /** Null: the currency of the account holding it. */
  currency?: string | null;
}


// ---------------------------------------------------------------- Household & Collaboration

export interface HouseholdMember {
  id: string;
  name: string;
  color?: string | null;
  avatar_icon?: string | null;
  role?: string | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
}


// ---------------------------------------------------------------- Goals & Canadian CRA

export type GoalType =
  | "SAVINGS"
  | "EMERGENCY_FUND"
  | "TFSA_ANNUAL"
  | "FHSA_ANNUAL"
  | "RRSP_ANNUAL"
  | "RESP_ANNUAL"
  | "HBP_REPAYMENT"
  | "DEBT_PAYOFF"
  | "NET_WORTH";

export interface Goal extends Attributed {
  id: string;
  name: string;
  type: GoalType;
  target_amount: number;
  current_amount: number;
  effective_current_amount: number;
  progress_percentage: number;
  /** The linked account's currency when it has no exchange rate, so its balance isn't counted. */
  unconverted_currency?: string | null;
  target_date?: string | null;
  emergency_fund_months?: number | null;
  excluded_category_ids?: string[] | null;
  linked_account_id?: string | null;
  owner_member_id?: string | null;
  notes?: string | null;
  /** Contribution goals: whether there was an account to count, and what was counted. */
  tracks_contributions?: boolean;
  tracked_year?: number | null;
  tracked_start?: string | null;
  tracked_end?: string | null;
  /** Whose accounts were counted; null for everyone's. */
  tracked_member_id?: string | null;
  created_at: string;
  updated_at: string;
  linked_account?: Account;
  owner_member?: HouseholdMember;
}

export interface EmergencyCategoryBreakdown {
  category_id: string;
  category_name: string;
  monthly_average: number;
  is_excluded: boolean;
}

export interface EmergencyFundCalcResponse {
  lookback_months: number;
  months?: number;
  months_selected: number;
  monthly_average_total_expense: number;
  monthly_average_included_expense: number;
  monthly_fixed_expense?: number;
  suggested_target_amount: number;
  suggested_target?: number;
  total_spent_in_period?: number;
  excluded_category_ids: string[];
  category_breakdown: EmergencyCategoryBreakdown[];
  categories?: EmergencyCategoryBreakdown[];
  /** Currencies left out because no exchange rate is known yet. */
  unconverted_currencies?: string[];
}

export interface CraLimitInfo {
  account_type: string;
  annual_limit: number;
  year_to_date_contributions: number;
  remaining_annual_room: number;
  /** More than this year's amount went in; room carried forward may still cover it. */
  exceeds_annual_amount?: boolean;
  /** Over even with the most room anyone could have carried forward. */
  is_over_limit: boolean;
  lifetime_limit?: number | null;
  total_lifetime_contributions?: number | null;
  notes: string;
  owner_member_id?: string | null;
  owner_member_name?: string | null;
}

export interface CraRrspInfo {
  owner_member_id?: string | null;
  owner_member_name?: string | null;
  year: number;
  contributed: number;
  /** The most new room the year can add for anyone, not this person's room. */
  dollar_limit?: number | null;
  window_start: string;
  window_end: string;
}

export interface CraRespInfo {
  account_id: string;
  account_name: string;
  owner_member_ids: string[];
  contributed: number;
  /** Only what Folio has recorded. */
  lifetime_contributions: number;
  lifetime_limit: number;
  exceeds_lifetime_amount: boolean;
  estimated_grant: number;
  more_for_full_grant: number;
}

export type RoomPlanName = "TFSA" | "FHSA" | "RRSP";

/** Your own room from your CRA notice for a plan. Private to you. */
export interface RoomPlan {
  plan: RoomPlanName;
  year: number;
  window_start: string;
  window_end: string;
  room: number | null;
  contributed: number;
  /** Negative when more went in than the room. */
  remaining: number | null;
}

export interface MyContributionRoom {
  /** False until your sign-in is linked to a household member. */
  linked: boolean;
  year: number;
  plans: RoomPlan[];
  unconverted_currencies?: string[];
}

export interface CraSummaryResponse {
  rrsp_year?: number | null;
  rrsp_annual_limit?: number | null;
  rrsp_window_start?: string | null;
  rrsp_window_end?: string | null;
  rrsp?: CraRrspInfo[];
  resp?: CraRespInfo[];
  year?: number;
  tax_year: number;
  tfsa_annual_limit: number;
  fhsa_annual_limit: number;
  fhsa_lifetime_limit: number;
  /** One person's limit times the people with such an account. */
  tfsa_total_limit?: number;
  fhsa_total_limit?: number;
  tfsa_contributed: number;
  tfsa_remaining_room: number;
  fhsa_contributed: number;
  fhsa_remaining_room: number;
  notes: string;
  limits?: CraLimitInfo[];
  /** Currencies left out because no exchange rate is known yet. */
  unconverted_currencies?: string[];
}


// ---------------------------------------------------------------- Cash Flow Forecast

export interface ForecastEvent {
  date: string;
  amount: number;
  description: string;
  event_type: "INCOME" | "MORTGAGE" | "LOAN" | "BILL" | "CARD" | "EXPENSE";
  account_name?: string | null;
}

export interface ForecastDataPoint {
  date: string;
  projected_balance: number;
  daily_net: number;
  /** What is scheduled that day, e.g. "Payroll: +$2,500.00". */
  notes: string[];
}

export interface CashFlowForecastResponse {
  start_date: string;
  end_date: string;
  days: number;
  starting_balance: number;
  lowest_projected_balance: number;
  lowest_balance_date: string;
  is_overdraft_risk: boolean;
  points: ForecastDataPoint[];
  events: ForecastEvent[];
  /** Currencies left out because no exchange rate is known yet. */
  unconverted_currencies?: string[];
  /** Complete months the everyday spending estimate averages; 0 means none yet. */
  averaged_months?: number;
  /** Loans whose payments could not be worked out and are missing here. */
  loans_not_included?: string[];
  /** The paycheque used, and whether it was estimated from past months. */
  pay_amount?: number;
  pay_is_estimate?: boolean;
  next_pay_date?: string | null;
  /** Everyday spending taken off each day, without the bills and loans listed. */
  daily_spending?: number;
  /** Cards with a balance but no payment due day: paid at month end in the forecast. */
  cards_without_due_day?: string[];
}

// ---------------------------------------------------------------- Bills

export type BillCadence =
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "BIMONTHLY"
  | "QUARTERLY"
  | "SEMI_ANNUAL"
  | "ANNUAL";

/** FOUND: seen in the history, nobody has said anything about it yet. */
export type BillStatus = "FOUND" | "CONFIRMED" | "DISMISSED" | "MANUAL";

export interface Bill {
  /** Null until someone confirms or dismisses it. */
  id: string | null;
  account_id: string;
  account_name: string;
  /** With the account, says which bill this is. */
  item_key: string;
  name: string;
  category_id: string | null;
  /** What it costs each time, always positive, in `currency`. */
  amount: number;
  currency: string;
  cadence: BillCadence;
  status: BillStatus;
  next_date: string | null;
  last_date: string | null;
  yearly_cost: number;
  /** The amount changes from time to time (hydro, for example): `amount` is typical. */
  amount_varies: boolean;
  /** Set when the price went up: what it was, and the first charge at the new price. */
  previous_amount: number | null;
  increased_on: string | null;
  /** Expected charges have stopped coming. Not counted in totals or the forecast. */
  has_stopped: boolean;
  /** Past charges found. */
  charge_count: number;
}

export interface BillsResponse {
  items: Bill[];
  /** In the household currency, without dismissed or stopped bills. */
  monthly_total: number;
  yearly_total: number;
  currency: string;
  unconverted_currencies: string[];
}

export interface BillInput {
  account_id: string;
  name: string;
  category_id: string | null;
  amount: number;
  cadence: BillCadence;
  next_date: string;
}

/** What someone says about a bill found in the history. */
export interface BillDecision {
  account_id: string;
  item_key: string;
  status: "CONFIRMED" | "DISMISSED";
}

/** Number format as stored server side (snake_case mirror of NumberFormatPrefs). */
export interface NumberFormatPreferences {
  preset: "en-CA" | "fr-CA" | "accounting" | "custom";
  negative_style: "minus" | "parentheses";
  /** The space option is a no-break space (U+00A0). */
  group_separator: "," | "." | " " | "'" | "";
  decimal_separator: "." | ",";
  symbol_position: "before" | "after";
  symbol_space: boolean;
}

/** What the person last chose on the cash flow forecast. */
export interface ForecastPreferences {
  days?: 30 | 60 | 90;
  pay_cycle?: "BI_WEEKLY" | "SEMI_MONTHLY" | "MONTHLY" | "NONE";
  /** Absent: use the estimate from past months. */
  pay_amount?: number;
  /** A payday to count the others from; it may be in the past. */
  next_pay_date?: string;
}

/** Appearance settings kept with the user's profile (GET/PUT /me/preferences). */
export interface UiPreferences {
  theme?: string;
  color_mode?: "light" | "dark" | "system";
  type_style?: string;
  number_format?: NumberFormatPreferences;
  sidebar_collapsed?: boolean;
  /** Accounts the dashboard leaves out of every figure. */
  dashboard_hidden_account_ids?: string[];
  /** The person's avatar; absent until they choose one. */
  avatar?: AvatarChoice;
  /** Optional columns and details shown per table (the "Show" chips). */
  table_columns?: Partial<Record<"ledger", string[]>>;
  dashboard_accounts_view?: "chart" | "list";
  forecast?: ForecastPreferences;
  birth_year?: number;
  /** First three characters of the postal code. */
  postal_prefix?: string;
  /** Compare with this region instead of the postal code's province. */
  comparison_region?: ComparisonRegion;
  family_type?: FamilyType;
  /** They have a workplace pension whose value isn't in Folio. */
  pension_not_counted?: boolean;
  /** Custom ordering of navigation tabs; top 5 appear in the mobile bottom bar. */
  nav_order?: NavTab[];
}

export interface PreferencesResponse {
  preferences: UiPreferences;
  updated_at: string | null;
}

// ---------------------------------------------------------------- Reports

export type ReportGroupBy = "category" | "payee" | "member" | "account" | "tag";
export type ReportKind = "expense" | "income";
/** previous_year: the same dates a year earlier. previous_period: the same length of time just before. */
export type ReportCompare = "previous_year" | "previous_period";

export interface ReportParams {
  /** First and last day, YYYY-MM-DD, both included. */
  start: string;
  end: string;
  group_by: ReportGroupBy;
  kind: ReportKind;
  compare?: ReportCompare;
  account_id?: string;
  /** A category id or "uncategorized". */
  category_id?: string;
  /** A member id or "unassigned". */
  member_id?: string;
  tag_id?: string;
}

export interface ReportGroup {
  /** An id, a payee's name, or "uncategorized", "unassigned" or "untagged". */
  id: string;
  label: string;
  /** Categories and tags only. */
  color: string | null;
  icon: string | null;
  /** Positive for normal spending or income; a refund lowers it and can make it negative. */
  total: number;
  /** Null when not comparing. */
  previous_total: number | null;
  transaction_count: number;
  /** Null when the total is zero or less. */
  share_percent: number | null;
}

export interface ReportMonth {
  /** "YYYY-MM". Every month of the range is there, empty ones too. */
  month: string;
  total: number;
  /** The month it is compared with, position by position; null when there is none. */
  previous_month: string | null;
  previous_total: number | null;
}

export interface ReportResponse {
  start: string;
  end: string;
  kind: ReportKind;
  group_by: ReportGroupBy;
  /** The dates compared with; null when not comparing. */
  previous_start: string | null;
  previous_end: string | null;
  total: number;
  previous_total: number | null;
  transaction_count: number;
  /** Largest first, at most 200, including groups that only the earlier dates have. */
  groups: ReportGroup[];
  /** What the listed groups leave out, summed. */
  other: { group_count: number; total: number; previous_total: number | null } | null;
  /** Tags: a transaction with two tags counts in both, so groups add up to more than the total. */
  groups_overlap: boolean;
  months: ReportMonth[];
  /** False when nothing at all was recorded in the earlier dates. */
  previous_has_records: boolean | null;
  currency: string;
  unconverted_currencies: string[];
}

// ---------------------------------------------------------------- Needs attention

/** One thing worth a look on the dashboard. Amounts are in `currency` where given, else the household's. */
export type AttentionItem =
  /** Counted as the ledger's own "uncategorized" filter counts them. */
  | { kind: "uncategorized"; count: number }
  /** An open bank account, card or line of credit with nothing new in 45 days. */
  | { kind: "stale_account"; account_id: string; account_name: string; last_date: string; days: number }
  /** This month, past its target and anything carried over. */
  | { kind: "over_budget"; category_id: string; category_name: string; spent: number; available: number; over: number }
  /** A mortgage or loan term ending within 120 days, or already over with no later term. */
  | { kind: "term_ending"; account_id: string; account_name: string; end_date: string; days: number }
  /** The cash flow forecast goes below zero. */
  | { kind: "shortfall"; date: string; first_date: string; lowest_balance: number }
  /** A bill that went up in the last 60 days. */
  | {
      kind: "price_increase";
      account_id: string;
      item_key: string;
      name: string;
      previous_amount: number;
      amount: number;
      currency: string;
      increased_on: string;
      yearly_increase: number;
    };

export interface AttentionResponse {
  /** Most pressing first. */
  items: AttentionItem[];
  currency: string;
}

// ---------------------------------------------------------------- Reconciling

/** A transaction that may be on the statement. */
export interface ReconcileRow {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  payee: string;
  raw_payee: string;
  /** Money in is positive, money out negative, on cards too. */
  amount: number;
  /** In a closed year: it counts when ticked, but isn't changed. */
  locked: boolean;
}

export interface ReconcileSummary {
  id: string;
  statement_date: string;
  statement_balance: number;
  transaction_count: number;
}

export interface ReconcileSheet {
  account_id: string;
  statement_date: string;
  /** Transactions before this day are taken as already checked. */
  since: string;
  /** True when unchecked transactions before `since` exist, so a longer look back shows more. */
  has_earlier: boolean;
  /** The ledger's balance at the end of the statement date, the way the account shows it: owed is positive on a card. */
  ledger_balance: number;
  /** +1 when money in raises the balance as shown, -1 on a card or line of credit. */
  direction: 1 | -1;
  currency: string;
  /** Oldest first; those already reconciled are left out. */
  rows: ReconcileRow[];
  /** The most recent statement agreed for this account. */
  last: ReconcileSummary | null;
}

/**
 * Difference = statement balance - (ledger balance - direction * sum of the rows not ticked).
 * Finishing needs exactly zero, which the server works out again.
 */
export interface ReconcileInput {
  statement_date: string;
  statement_balance: number;
  since: string;
  /** The rows on the statement. */
  transaction_ids: string[];
}
