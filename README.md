<p><img src="frontend/public/folio-icon.svg" alt="" width="72" height="72"></p>

# Folio

Folio is a self-hosted personal finance tracking, statement ingestion, and household budgeting application. Built with **FastAPI**, **PostgreSQL**, and a **React 19 + Vite + Tailwind CSS PWA**, it is engineered for high performance on desktop and mobile, with an optional low-cost AWS SAM serverless deployment (CloudFront + Lambda + Aurora DSQL) in `ca-central-1`.

Folio combines high-density desktop statement parsing and data entry with responsive mobile consultation (charts, budget meters, net worth progression), tailored for Canadian and North American households.

---

## Table of Contents

- [Core Capabilities](#core-capabilities)
  - [1. Multi-Tier Auto-Classification Engine](#1-multi-tier-auto-classification-engine)
  - [2. Canadian Personal Finance & Household Collaboration](#2-canadian-personal-finance--household-collaboration)
  - [3. Dedicated Goals & CRA Contribution Tracking](#3-dedicated-goals--cra-contribution-tracking)
  - [4. Envelope Budgeting & Cash Flow Trajectory Forecasting](#4-envelope-budgeting--cash-flow-trajectory-forecasting)
  - [5. Multi-Format Statement Ingestion & Deduplication](#5-multi-format-statement-ingestion--deduplication)
  - [6. Investment Performance & Portfolio Analytics](#6-investment-performance--portfolio-analytics)
  - [7. Exact Minor-Unit Money Architecture](#7-exact-minor-unit-money-architecture)
  - [8. Interactive Ledger & Transfer Pairing](#8-interactive-ledger--transfer-pairing)
  - [9. Tags](#9-tags)
  - [10. Receipts](#10-receipts)
  - [11. Reports](#11-reports)
  - [12. Built-in Canadian Demo Dataset](#12-built-in-canadian-demo-dataset)
- [Accessibility](#accessibility)
- [Architecture](#architecture)
  - [Performance Notes](#performance-notes)
  - [Installing the App & Updates](#installing-the-app--updates)
- [Quick Start (Local Development)](#quick-start-local-development)
  - [Prerequisites](#prerequisites)
  - [1-Command Local Launcher](#1-command-local-launcher)
  - [First Run: Master Passphrase Vault](#first-run-master-passphrase-vault)
  - [Database Migrations & Maintenance](#database-migrations--maintenance)
  - [Updating the Comparison Figures](#updating-the-comparison-figures)
- [Running Automated Tests](#running-automated-tests)
- [CI/CD & Automated Security](#cicd--automated-security)
- [Docker Compose Setup](#docker-compose-setup)
- [Security & Zero-Trust Architecture](#security--zero-trust-architecture)
- [Data Handling](#data-handling)
- [Limits](#limits)
- [AWS SAM Serverless Deployment](#aws-sam-serverless-deployment)
  - [Deploying](#deploying)
  - [Saved Settings (samconfig.toml)](#saved-settings-samconfigtoml)
  - [First-Time Sign-In & Managing Users (Invite-Only Cognito)](#first-time-sign-in--managing-users-invite-only-cognito)
  - [Serverless Architecture Highlights](#serverless-architecture-highlights)
  - [Observability & Alarms](#observability--alarms)
  - [Costs](#costs)
  - [Tearing Down](#tearing-down)
- [Backups & Restore](#backups--restore)
- [Rolling Back a Deploy](#rolling-back-a-deploy)
- [Configuration Reference](#configuration-reference)
- [License](#license)

---

## Core Capabilities

### 1. Multi-Tier Auto-Classification Engine

Folio features an offline-first, 4-tier cascading auto-classification engine that automatically categorizes incoming transactions, learns from historical user choices, and optionally recurses to cloud AI for ambiguous merchants.

```mermaid
flowchart TD
    TXN["Incoming Transaction\n(Payee, Amount, Notes, Date)"] --> T1{"Tier 1:\nDeterministic Rules Engine\n(Exact / Starts-With / Contains / Regex)"}
    T1 -- Match --> RES1["Classified (Tier 1)\nConfidence: 1.0 (100%)\nStatus: Auto-Assigned"]
    T1 -- No Match --> T2{"Tier 2:\nHistorical Bayesian Learner\nP(Category | Payee)"}
    T2 -- "Conf >= 0.85" --> RES2["Classified (Tier 2)\nConfidence: 0.85-0.98\nStatus: Auto-Assigned"]
    T2 -- "No/Low Match" --> T3{"Tier 3:\nMulti-Signal Canadian Heuristics\n(Token Jaccard + Sign / Flow)"}
    T3 -- "Conf >= 0.75" --> RES3["Classified (Tier 3)\nConfidence: 0.75-0.80\nStatus: Auto-Assigned"]
    T3 -- "Conf < 0.75 / Unmatched" --> B_CHECK{"Bedrock Recourse Enabled?\n(FOLIO_BEDROCK_ENABLED)"}
    B_CHECK -- No --> UNC["Uncategorized\nMarked for Review\n(Conf < 0.75 or 0.0)"]
    B_CHECK -- Yes --> T4["Tier 4:\nAWS Bedrock Converse API\n(Amazon Nova Micro)"]
    T4 -- Response --> CACHE["Auto-Learned to Tier 1 Rule\n(Zero Bedrock repeats)"]
    CACHE --> RES4["Classified (Tier 4)\nConfidence: 0.80-0.95\nStatus: Auto-Assigned"]
```

#### The Four Tiers Explained

- **Tier 1 — Deterministic Rules Engine**:
  - Evaluates user-defined and default rules using `EXACT`, `STARTS_WITH`, `CONTAINS`, and safe bounded `REGEX` pattern matching across both merchant payees and bank memo/notes (`Description 2`).
  - Your own rules, written or learned, run before the built-in ones, so correcting a payee sticks. Within each group the priority decides (1 first).
  - Under **Rules** you can create, edit, turn off or delete a rule, and limit it to one account. Changes apply to what is classified from then on; transactions already categorized stay as they are.
  - `CONTAINS` matches from the start of a word: `ESSO` matches `ESSO1234` but not `CAFE ESPRESSO`. A pattern of five characters or fewer must also end the word (`MOBIL` does not match `MOBILE`), apart from a plural `S` or a glued `COM`. To match inside a word, use `REGEX`.
  - A learned pattern always comes from the statement's own wording. Accepting what a built-in rule suggested learns nothing new.
  - Prioritized by numeric rank (lower number = higher priority).
  - Matches execute in $< 1\text{ ms}$ with **100% confidence**.
  - Seeded with North American and Canadian merchant & banking patterns (transfers, Interac e-Transfers, mortgages, auto loans, credit card payments, municipal bills, bank rebates/interest, Costco, Loblaws, Metro, Hydro-Québec, Bell, Rogers, SAQ, LCBO, Petro-Canada, Tim Hortons, etc.).
  - **Generic-Payee Adaptive Learning Guard**: When categorizing a transaction with an uninformative bank label (such as `MISC PAYMENT`, `Payment`, `Transfer`, `Email Trfs`, or `LOAN`), Folio extracts a cleaned rule pattern from its specific memo/`notes` instead of learning an over-broad rule on the generic prefix.

- **Tier 2 — Historical Bayesian Frequency Learner**:
  - Dynamically calculates the empirical probability distribution $P(\text{Category} \mid \text{Payee})$ across your ledger history.
  - Scales confidence by sample size:
    $$N=1 \rightarrow 85\%, \quad N=2 \rightarrow 90\%, \quad N \ge 3 \rightarrow 95\%-98\%$$
  - Falls back to the past merchant with the most similar name, so branch or terminal numbers don't matter (e.g. `TIM HORTONS #4122` matches `TIM HORTONS #102`). Cities, provinces, bank wording and reference numbers are ignored: two merchants in the same town are not a match.

- **Tier 3 — Multi-Signal Canadian & US Household Heuristics**:
  - 22 granular Canadian and US household categories with bilingual English and French keyword dictionaries.
  - Token-set fuzzy **Jaccard distance** matching with typo tolerance for words of six letters or more. Place names are ignored, so `SAINT-LAMBERT` never decides a category.
  - Cashflow directional validation: distinguishes positive inflows (payroll, government benefits, GST credits) from negative outflows (utilities, subscriptions, bank fees).

- **Tier 4 — Optional AWS Bedrock AI Recourse (Zero Recurring Cost)**:
  - If a novel or ambiguous merchant cannot be resolved locally, Folio can optionally recurse to the AWS Bedrock Converse API using **Amazon Nova Micro** (`amazon.nova-micro-v1:0`) or Claude 3 Haiku in `ca-central-1`.
  - **Zero-Repeat Self-Learning**: When Bedrock successfully classifies an unrecognized merchant, Folio automatically stores a new Tier 1 exact rule in the database. Bedrock is **never invoked twice** for the same merchant pattern. The rule's pattern comes from the bank's text, not the model's wording, and an existing rule is never changed. Previews, dry runs and the sandbox save nothing.
  - **Graceful Offline Fallback**: If AWS credentials, Bedrock access, or network are unavailable, the engine gracefully continues using local tiers without throwing errors.

#### Interactive Sandbox & Batch Operations

- **Classification Engine & Sandbox Tab**: Located in the Rules Manager, providing a real-time diagnostic playground with a live confidence meter, tier badges, matched pattern preview, and decision explanations.
- **1-Click Batch Auto-Classification**: Detects all uncategorized ledger transactions and classifies them in bulk with configurable minimum confidence thresholds (e.g. auto-assign $\ge 0.75$, flag $< 0.75$ for review). Through the API and MCP, a dry run also lists up to 200 proposed categories with the reason for each, least certain first.

---

### 2. Canadian Personal Finance & Household Collaboration

Folio is architected for Canadian legal, tax, and banking realities:

- **Multi-Member Collaborative Vault**:
  - Supports multi-user household collaboration with entities (`HouseholdMember`).
  - **Adding someone** (Household > Add someone) is one step: their name, relationship and colour, then either **Can sign in** (their email and what they can do; they get an invitation with a temporary password) or **No sign-in (bookkeeping only)**, for a child or anyone whose accounts you manage. A dependent starts as bookkeeping only, and a dependent who is invited starts as View only. A member without a sign-in can be invited later from their row (the envelope). The name you type goes into their sign-in profile and their household member, so nobody shows up as a bare email.
  - **Welcome**: on first sign-in, anyone the household doesn't know by name yet (including the owner invited by `deploy.ps1`) is asked once "what should we call you?". That names them and creates or links their household member; "Not now" asks again next session.
  - **Sign-ins** (Household > Sign-ins): everyone who signs in shares the one household ledger. Each person has a role. An **Owner** edits everything and manages who has access. A person who **Can edit** adds and changes accounts, transactions, budgets and goals. A **View only** person sees everything they are allowed to see and changes nothing: their edit buttons, Import and Rules are hidden, and the server refuses their changes either way. Owners change roles, resend invitations, pause access (which signs the person out everywhere at once and disconnects their AI assistants for good: they connect them again after access is resumed) and remove sign-ins. Someone who was removed can be added again. A sign-in nobody in Folio invited starts as View only. The last owner cannot be demoted or removed.
  - **Who you are**: your sign-in is linked to a household member (the welcome step does it; you can change it under Sign-ins). New accounts, transactions and goals you add are then yours, and the dashboard gets a **Mine** quick filter (accounts you own, alone or jointly).
  - **Account owners and privacy**: every account belongs to at least one member (joint accounts to several). New and imported accounts default to you, and a member can't be removed while they are an account's only owner. Its owners choose who sees it:
    - **Household**: everyone sees it and its transactions.
    - **Totals only**: others' net worth, cash flow, budgets and goals include it, but they never see its name, institution, details or transactions. It appears to them as a locked "Sam's account" with its balance.
    - **Private**: only its owners know it exists; it is left out of everyone else's totals too.

    Owners are the sign-ins linked to the account's members; the household Owner role does not override an account's privacy. Only an account's owners can change who sees it, and hiding an account requires the person hiding it to be one of its owners, so nobody can hide an account from themselves or a child's account from everybody. The rule is enforced by the server on every query, not just in the screens: a hidden account and its transactions, balances, holdings and statements are simply absent, and opening one by its address answers "not found". Closing a year still locks and archives every account; downloading a year's archive is refused to anyone who cannot see all of the accounts in it, and the list of closed years counts only the transactions each person can see. An account deleted since then is judged as it was when the year was closed: the archive opens for everyone if it was a household account, and otherwise only for its owners (archives made before this release don't record owners, so theirs open only to the single passphrase owner). An uploaded statement that isn't tied to an account yet is visible to, and deletable by, only the person who uploaded it. With a single passphrase there is nobody to hide anything from, so the choice is not shown.
  - **Who changed what**: accounts, transactions, budgets, goals, holdings, rules and imports record who added them and who last changed them. The transaction editor shows "Added by Sarah · edited by Michael" once more than one person uses the vault.
  - Canadian statutory ownership rules: Registered accounts (**TFSA**, **RRSP**, **FHSA**, **RESP**) are legally individual, while **Chequing**, **Savings**, and **Mortgages** support joint ownership.
  - **Closing an account** (Accounts > **Close account**): a closed account leaves lists, pickers and totals, keeps its history, and can be reopened.
    - It must be empty first: a balance of exactly zero and no holdings. The closing date defaults to today, and can't be in the future or before the account's latest transaction.
    - While closed it stays at zero: nothing can be added to it, imported into it, deleted from it or changed in amount, date or account. Categories, payees, notes, people, tags, transfer links and the account's name can still be edited.
    - Past net worth, spending, income, year archives and registered contributions still include it. Net worth counts it at every month end before the closing date and as zero from then on.
    - **Closed accounts** at the foot of the Accounts page offers **Reopen**, **View transactions** and delete. Importing a file that matches a closed account asks you to reopen it instead of creating a second one.
  - Granular household member filtering across the ledger, account balances, and goal tracking.
  - **Dashboard account filter**: choose which accounts the dashboard counts. Quick filters cover whole families (chequing and savings, credit cards, loans and lines, registered, investments, property) and appear only for families you have; a menu picks single accounts. Every figure follows the selection: net worth and its history, income, spending, cash flow and top categories. The choice is saved with your preferences, and new accounts are counted until you hide them.
  - **Dashboard months**: step back to any past month's income, expenses, savings, cash flow and top categories. Net worth, accounts and goals always show today.
  - **Dashboard links**: categories, the cash flow chart, the monthly figures and accounts open the matching transactions or report. Those pages cover all your accounts, including ones the dashboard filter leaves out.
  - **Needs attention** lists what is worth a look, each with a link to where it is fixed. It is about today and every account you can see in detail, whatever month or accounts the dashboard shows, and disappears when there is nothing:
    - a projected cash shortfall, from your own forecast choices
    - budget categories over target this month
    - loan and mortgage terms ending within 120 days, or already over
    - bills that went up in the last 60 days
    - bank accounts, cards and lines of credit with nothing new in 45 days
    - transactions without a category
  - Member relationships: Self, Partner or spouse, Dependent or child, Roommate or housemate, and Other.

- **Canadian Mortgage Mathematics**:
  - Implements **semi-annual compounding, not in advance**, as mandated by the Canadian *Interest Act* (s. 6), alongside `MONTHLY` compounding for variable-rate and US mortgages/loans.
  - **Exact schedules**: amortization runs in whole cents. Each period's interest is rounded half-up to the cent, so the schedule adds up to the penny. The payment estimate shown while you fill in a loan term comes from the server (`GET /api/accounts/loans/payment-estimate`), so the screen and the schedule agree. A loan term needs an interest rate and a payment (through the API, an amortization length can stand in for the payment).
  - Supports all customary Canadian payment cadences across term loans: **Monthly (12/yr)**, **Semi-monthly (24/yr)**, **Bi-weekly (26/yr)**, **Accelerated bi-weekly (26/yr, monthly ÷ 2)**, **Weekly (52/yr)**, and **Accelerated weekly (52/yr, monthly ÷ 4)**.
  - **Mid-life Terms & Arbitrary Balance Checkpoints**: anchor any term loan to the amount owing on any statement or renewal date (plus an optional next payment date to match your debit day), track renewals in term history, and keep the Loans view centered on today's balance and upcoming schedule.
  - **Prepayments & Lump Sums**: model one-time lump sums, annual recurring lump sums, and recurring extra principal per payment, with exact-date schedule entries, cash-flow forecast integration, and live interest and time saved calculations. Note: checkpoints dated between scheduled payments step from the preceding payment date on the payment grid.

- **Starting Balances That Survive Imports**:
  - Enter an account's balance with the day it is for (Accounts > edit > balance and "As of date"), such as the closing balance on a statement or today's balance on your bank's site. The balance is that amount plus every transaction dated after that day, so importing only part of an account's history no longer leaves it at the sum of those rows. Transactions on or before that day, imported earlier or later, are taken as already in it.
    - Example: you enter $2,000.00 as of March 31. A $50 purchase dated April 2 takes it to $1,950.00, whether you import it now or next month. A purchase dated March 20 changes nothing: it is taken as already in the $2,000.00.
- Without a date the balance is the sum of all the account's transactions. A term loan's balance follows its current term's checkpoint (the amount owing on its "as of" date, adjusted for later payments and interest). An investment account that has holdings is valued from them (quantity times the latest price), not from its transactions: statement imports and edits leave its balance alone, and only a price refresh, a typed price or a change to the holdings moves it, right away. Deleting its last holding makes it follow its transactions again. The anchor is not a transaction, so it never counts as income or spending.
  - Migration `0007` anchors term loans to their latest checkpoint, and accounts that have a balance but no transactions to that balance as of the day it runs.

- **The Dashboard**:
  - **This month** shows income, expenses and net savings, each with how it moved since the same days last month, such as "▲ $420 (8.2%) vs Nov 1–25". On the last day of a month, the comparison is with the whole month before. Colour says good or bad (higher spending is red), the arrow says up or down, and pressing the line shows both amounts. Transfers are left out and the account filter applies. A month before with no records reads "Nothing to compare yet".
  - **Where you stand** puts your net worth, home, mortgage, RRSP, TFSA and cash next to the median family of your age group and region, with two measures under them: debt as a share of what you own, and your saving rate. It needs the birth year from [your profile](#about-you) and pauses while the account filter leaves anything out, since part of your money next to a family's whole would mislead.
    - Medians are among families that have one of each, in the survey's dollars. Figures the survey marks "use with caution" are labelled, and those it withholds are shown as not published, never as $0. The next age group's typical net worth is shown too.
    - The RRSP row includes RRIFs, LIRAs and LIFs, as the survey's does. The survey also counts workplace pensions and vehicles, so the section says when yours seem to be missing from Folio.
    - The saving rate covers up to 12 complete months. Statistics Canada counts mortgage principal as saving, so it does here, though it is spending everywhere else in Folio. When whole payments are filed as principal, or as transfers to the mortgage, the interest is estimated from the mortgage's balance and rate and taken out. With no mortgage account to estimate from and nothing filed as interest, no part of the payments counts as saving.
    - Accounts someone shares as **Totals only** count in your net worth and debt share, but never in the single rows, which would give away what they are.
  - **Your goals** sit in the same section, with the target date and what each needs per month. **Show history** opens the net worth chart.
  - **Accounts** are two bars on one scale, what you own and what you owe, with net worth as the gap between them. Open a group to see its accounts. **Chart / List** switches to the plain list, and the choice is saved with your preferences.

- <a id="about-you"></a>**About you** (Your profile > About you): birth year, postal code, the region to compare with, whether to compare you as a family or a person on their own, and whether you have a workplace pension whose value isn't in Folio. All are optional, and only you can see them, not the rest of your household.
  - Folio keeps only the first three characters of the postal code. They give the province to compare with; you can choose a surveyed city or all of Canada instead.
  - The comparison asks the server for an age group, a region and a family type, never the birth year or postal code. The published figures ship with Folio, so nothing about you is sent to Statistics Canada or anyone else.

- **Net Worth History**:
  - Each past month end is worked out from the records whenever the dashboard loads, so statements imported today fill in the past, and correcting an old transaction corrects the chart. The current month is today's balance.
    - Bank accounts, cards and lines: today's balance with later transactions undone. This is as complete as the imports are.
    - Loans with terms: the payment schedule, across renewals, up to the day the current balance is for.
    - Homes, vehicles and other assets: a straight line between the values entered. Add the price paid or an appraisal under Accounts > edit > Past values; entering a new current value keeps the one it replaces. The dashboard says when a line is estimated.
    - Investments: the value recorded at the time, else the holdings at that day's prices.
  - A month in which nothing is known is a gap, not $0. An account whose earlier balance is unknown is left out of those months, and the dashboard names it. Other currencies are converted at the latest stored rate.
  - The change "vs last month" under your net worth counts only accounts whose balance is known at the end of last month, or that started from zero since, so importing an account isn't a gain. It says how many it leaves out and names them. It is hidden when one of those is shared with you as **Totals only**, since the difference would give its balance away.

- **Liability Balances Are the Amount Owed**:
  - Transactions keep cash-flow signs on every account (a card purchase is negative, a payment to the card positive), but a card, loan, line or mortgage balance is stored as the positive amount owed. A card paid beyond its balance shows as in credit.
  - Imported statements (including RBC CSV exports with Visa, MasterCard and Royal Credit Line rows) produce positive balances for those accounts. Balances recorded negative before this change were flipped when that release migrated the database (now part of the baseline); balances typed in by hand as positive were left alone.
  - Credit cards with a limit show how much credit is left: a bar of the limit used (calm under 30% utilization, the level Canadian credit bureaus treat as healthy, amber to 75%, red above or over the limit) with the amount available. The dashboard's account list shows the amount left too.

- **Revolving Lines of Credit and HELOCs**:
  - No term or original principal: the balance goes up and down as you draw and repay.
  - The minimum monthly payment is interest-only by default. It can instead be set to a percentage of the balance, and is never less than that month's interest.
  - The Loans view projects the next 12 months at the minimum payment, and the cash flow forecast includes that payment.

- **Delayed Market Quotes & Bank of Canada Valet FX**:
  - Free, keyless quotes for TSX and TSX Venture (`.TO`, `.V`), US equities and ETFs, and crypto, delayed about 15 minutes. Yahoo Finance's chart endpoint is tried first; for TSX and TSX-V listings, TMX Money's quote endpoint fills in when Yahoo doesn't answer. Neither is an official API, so every failure is logged and reported by symbol with its reason.
  - Symbols are matched to their listing: `XEQT` typed in a CAD account resolves to `XEQT.TO` (then `.V`, then US), the Add holding dialog previews the match with its name, exchange and price, and a bare symbol never becomes a second, unquotable security. Any that already existed were merged when that release migrated the database (now part of the baseline).
  - Quotes refresh by themselves once per browser session when Investments opens, then only when you press Refresh prices, with the time of the last refresh shown. A listing is not fetched outside its trading hours once its close is recorded (TSX and US regular hours 9:30-16:00 ET, US pre-market from 4:00 and after hours to 20:00), nor twice within 10 minutes. A price you type in for a day is never overwritten by a fetched one.
  - Delayed prices carry a small "D" marker, US pre-market and after-hours prices a "Pre" or "Post" marker (with the regular close beside them); the marker's tooltip names the source and quote time. Hand-entered prices carry none.
  - Integration with the official **Bank of Canada Valet API** for daily USD/CAD exchange rates (`FXUSDCAD`) and automated portfolio revaluation.
  - **Mixed currencies**: an account in another currency (a USD account in a CAD household, say) is converted to the household currency in net worth, dashboard totals, analytics, budgets, the cash flow forecast and goals linked to it. The Accounts page shows each account in its own currency. Rates are kept in the `fx_rates` table, saved whenever quotes refresh or USD/CAD is fetched. A currency with no stored rate is left out of the totals instead of being added at face value, and the page says so: "Not included: balances in USD (no exchange rate yet)."
  - Privacy-preserving: no financial aggregators or API keys; requests carry only ticker symbols.

---

### 3. Dedicated Goals & CRA Contribution Tracking

Folio provides statutory tracking for Canadian tax-advantaged accounts:

- **CRA Statutory Contribution Limits**:
  - **TFSA (Tax-Free Savings Account)**: Tracks the statutory annual limit per tax year ($7,000 for 2026, $7,500 for 2027) with historical room accounting; later years use the newest published limit.
  - **FHSA (First Home Savings Account)**: Tracks the $8,000 annual contribution room and $40,000 lifetime cap.
  - **RRSP**: Counts each person's contributions over the CRA's window, from the day after one year's 60-day deadline to the next (3 March 2026 to 1 March 2027 for 2026). The year's dollar limit ($33,810 for 2026) is shown as the most anyone can add in new room, not as your room.
  - **RESP**: Each account shows the year's contributions, the lifetime total Folio has recorded against the $50,000 per child, and an estimate of the basic Canada Education Savings Grant (20%, up to $500 a year). Government grants paid into the plan aren't counted as contributions.
  - Contributions are money put in: buys, sales, dividends, interest and transfers between two of your own accounts of the same kind don't count. For the whole household, the limit is one person's limit times the people with such an account.
  - When someone puts in more than the year's amount, Folio suggests checking their room with the CRA. It calls it an excess only when it is certain (an FHSA over $16,000 in a year or $40,000 in a lifetime), because it doesn't know the room carried forward from earlier years.
- **Room from your CRA notice**: on the Goals page you can enter your own TFSA, FHSA or RRSP room for a year and see what is left of it. Only you can see it: not other people in the household (owners included), and not connected AI apps. Your sign-in has to be linked to your household member first.
- **Contribution goals**: a TFSA, FHSA, RRSP or RESP goal follows the contributions of the target date's year (or this year), never an account balance. Room is personal, so all of that person's accounts of the plan count; an RESP goal linked to an account counts that one. A typed amount is used only while there is no account to count. For someone else, only the accounts you can see are counted.
- **Net worth goals**: a Net worth goal follows the household's whole net worth, whatever the dashboard's account filter hides, with nothing to link or update.
- **Debt goals**: a debt payoff goal linked to a loan or card shows what has been paid off: the debt to clear, less what is still owed.

- **Interactive Emergency Fund Auto-Calculator**:
  - Models **3, 6, 9, or 12 months** of survival cash cushion based on the average of the last complete months of spending, net of refunds.
  - **Discretionary Category Exclusion**: Interactive checkboxes allow toggling off non-essential lifestyle categories (Dining Out, Travel, Shopping) to model lean survival targets versus standard lifestyle targets.
  - Links directly to liquid cash accounts (e.g. High Interest Savings Accounts).

---

### 4. Envelope Budgeting & Cash Flow Trajectory Forecasting

- **Categories**: a flat list (no subcategories), each with a colour and an icon. Names are unique, ignoring case, spacing and punctuation. Under **Rules > Categories** you can add categories of any type, rename and restyle them, merge one into another of the same type, or delete one; merging and deleting first show what will change. A category used in a closed year can't be merged or deleted.

- **Envelope Budgeting with Rollovers**:
  - Category-by-category rollover toggle (`is_rollover`).
  - Surplus savings roll forward into next month's envelope to cushion upcoming expenses.
  - Deficits (overspending) strictly reduce next month's available cushion, preventing budget leakage.

- **Targets carry forward**: a month you have never changed shows the targets (and income target) of the latest earlier saved month, and says which. Looking at it saves nothing. The first change to it (setting, adding or removing a target) saves the whole month, which is then shown exactly as saved. Rollover runs through months that were never saved. Notes are not carried.
- **Planned** is the sum of the category targets.
- **Status of each category**: *Over limit* past its target plus anything rolled over, *On target* when spending matches that to the cent, *Near limit* from 80% used only while spending is ahead of the share of the month gone, *No target* for spending without one, *Unspent*, and otherwise *On track*.

- **Bills** (**Budget > Bills**): recurring charges, weekly to yearly, with their next date, yearly cost and price increases.
  - Found in the last 13 months of transactions (about two years for yearly bills) from the payee, regular dates and steady amounts; bills that vary, such as hydro, show a typical amount. Weekly to quarterly bills need three charges, twice-yearly and yearly ones two. Transfers, income, and habits such as groceries, restaurants, shopping and fuel are never suggested.
  - Confirm a bill, mark it *Not a bill*, or add one by hand. Found bills count in the totals and the forecast until dismissed. A bill whose charges have stopped is set apart and no longer counted.
  - A bill entered by hand takes over past charges at about its price near its dates, so they aren't counted as everyday spending too.
  - Bills on accounts someone keeps private or shares as totals only appear to nobody else.

- **30/60/90-Day Cash Flow Trajectory Simulation**:
  - Dynamic forward-looking trajectory modeling Canadian 26-pay-period bi-weekly, semi-monthly, and monthly payroll cycles alongside debt and mortgage amortization schedules.
  - Pay starts as an estimate from past months, labelled as one, until you enter your own. Your choices are remembered with your profile.
  - Bills land on their dates. Each credit card's whole balance is paid on its *Payment due day* (set on the account), or at month end if there is none, and the page says which cards that affects.
  - Everyday spending is the average of up to the last three complete months, without the bills and loan payments listed. Loan payments come from their schedules and are not counted twice, even when they also look like a bill; a loan whose payments can't be worked out is named instead of silently left out.
  - Real-time zero-liquidity floor detection and advance cash deficit warning alerts.

- **Interactive Sankey Cashflow Diagram**:
  - Visualizes monthly income flowing into expense categories and net savings.
  - Internal transfers (credit card payments and inter-account transfers) are automatically identified and separated so cash flow summaries reflect true external expenditures.

---

### 5. Multi-Format Statement Ingestion & Deduplication

- **Empty-Workspace & Multi-Account Auto-Detection**:
  - Upload a bank export directly into an empty workspace (or select **Auto-detect from file**) to automatically detect accounts, infer Canadian account types (`CHECKING`, `SAVINGS`, `HISA`, `CREDIT_CARD`, `LINE_OF_CREDIT`, etc.) and institutions, mask account/card numbers to `*XXXX`, and review or rename accounts before committing.
  - Supports single-file multi-account exports (such as RBC CSV exports combining Chequing, Savings, Visa, MasterCard, and Royal Credit Line rows), matching existing accounts by `*XXXX` mask on subsequent re-imports, automatically pairing offsetting cross-account transfers, and propagating manual category selections to identical uncategorized rows in the import preview.
- **Multi-File Batch Upload & Chunked Commits**:
  - Select or drop multiple CSV, PDF, and OFX/QFX/QBO files at once (or click **Add files** during review, which keeps the rows, categories and accounts already chosen). Files upload and preview in a bounded parallel queue (3 at a time, with progress and cancel) so batches work safely within AWS Lambda's payload and timeout limits.
  - Previews consolidate matching accounts across files, highlight cross-file transfers, filter by account/status (`New`, `Possible duplicates`, `Duplicates`, `Closed year`), paginate large batches (100 rows per page), and commit sequentially in 500-row chunks while attributing each imported transaction to its source `StatementFile`.
  - An import that stops partway can be retried safely: rows already saved are skipped and counted, and an account the first try created is used again instead of being made twice.
- **CSV Auto-Detection**:
  - Auto-detects delimiters (comma, semicolon, tab), `cp1252`/UTF-8 encodings, and column layouts across major Canadian institutions (RBC, TD, BMO, Scotiabank, CIBC, Desjardins, National Bank, Tangerine, EQ Bank, Wealthsimple) and US/Global banks (`Debit`, `Credit`, `Amount`, `Description 1`, `Description 2`, `CAD$`, `USD$`).
  - Files without a header row are read by position when the layout is clear: date, description, then amount (and balance) or debit and credit (and balance). Otherwise the upload fails with a message asking for a header row.
  - Dates are read day first or month first for the whole file: one date such as `15/08/2026` settles it. If no date does, month first is assumed.
  - Amounts may use English or French notation (`1,234.56`, `1 234,56`), a leading or trailing minus, parentheses, or `CR`/`DR`.
  - A credit card file that prints purchases as positive and payments as negative is turned into money out and money in.
- **PDF Bank Statements**:
  - Dedicated coordinate-based extraction via `pdfplumber` for **RBC PDF statements** across Personal Banking/Chequing, Personal Savings (eSavings/HISA, Leo's Young Savers), Visa & MasterCard (sidebar-isolated, FX notes preserved, payment/purchase sign-normalized), and Royal Credit Line (memo `Interest/Fees/Insurance` column skipped to match RBC CSV exports and avoid double-counting chequing-debited interest; annual summaries yield 0 rows cleanly).
  - Tabular transaction and text pattern extraction fallback using `pdfplumber` for other banks. A running balance column is told apart from the amount and used to work out which way the money went; otherwise the account type and the statement's own signs decide. Dated lines without a readable amount are listed as skipped rows.
- **OFX / QFX / QBO Formats**:
  - Direct ingestion of bank export formats via `ofxtools`, including statement currency (`CURDEF`) and account metadata detection. Each row keeps the calendar date printed in the file, whatever its time zone.
- **Zero-Duplicate Import Engine**:
  - Deterministic SHA-256 fingerprinting per transaction:
    $$\text{SHA-256}(\text{account\_id} \mid \text{date} \mid \text{amount\_cents} \mid \text{raw\_payee})$$
  - Filters out exact duplicate rows across overlapping statement imports (and across files within the same batch).
  - Flags non-exact matches sharing the same `(account_id, date, amount_cents)` as **Possible duplicate** (deselected by default in the review table) to catch overlapping PDF ↔ CSV imports where merchant wording differs slightly.
  - Identical rows within one statement (two coffees on the same day for the same amount) are kept as separate transactions: the second and later occurrences get an occurrence number appended to the fingerprint, and the first keeps the original fingerprint so earlier imports still de-duplicate. The occurrence number travels with the row, so importing only the second coffee of an overlapping export works.
- **Transfer Pairing**: Opposite amounts in two accounts within 3 days are paired when they share a currency and nothing says otherwise. A row categorized as income or spending is paired only if it reads as a transfer, or as a payment arriving on a card or loan; loan payments pair whatever their category.
- **Unreadable Rows**: Rows whose date or amount cannot be read are skipped and listed in the import preview ("N rows skipped because they couldn't be read") instead of being imported with a guessed date.
- **Upload Storage & Size**: Statement files are limited to `FOLIO_MAX_UPLOAD_MB` (25 MB by default, 4 MB on AWS) per file. Uploaded statements are **never stored in S3** (the bucket holds only closed-year archives and [receipts](#10-receipts)). On AWS Lambda, uploads are ephemeral and discarded immediately after parsing—only the `StatementFile` metadata record is saved in Aurora DSQL. On local/Docker installs, a SHA-256-deduped copy is kept under `backend/data/uploads/` until removed via `DELETE /api/ingestion/statement-files/{id}`. See [Limits](#limits).

---

### 6. Investment Performance & Portfolio Analytics

- **Holdings, Lots & Cost Basis**:
  - Individual purchase lot tracking with cost basis and disposal accounting.
  - Fractional-share precision (`Numeric(28, 8)`) for modern brokers and crypto. Prices per unit keep eight decimals too (`Numeric(20, 8)`): a value is the exact price times the quantity, rounded to the cent once, and a price under a dollar is shown with the decimals it needs.
  - **Currencies**: every price keeps the currency it was quoted in, and is shown in it. Market value, cost basis and gains are in the account's currency: a US listing in a CAD account, or a Canadian one in a USD account, is converted at the latest stored rate. Folio keeps only the latest rate, so past values, and the returns worked out from them, use it too. Without a rate, the holding is shown at cost and says so. A price you type is in the account's currency (in **Add holding**, in the currency of the listing found, which the form names).
  - **Add holding** looks up the symbol as you type (`XEQT` → `XEQT.TO`). It fills in the security's name and today's price, and shows the market value (quantity × price). You can type over either one. The price is saved with the holding, so the holding and the account's balance are valued straight away. A looked-up price keeps its source, so a later quote refresh updates it. A price you typed counts as entered by hand: refreshes leave it alone for that day. When the account has cash, **Pay with cash in this account** takes the cost and commission out of it and records the purchase.
- **Recording Activity**:
  - **Record activity** (or **Record sale** on a holding) takes a contribution, withdrawal, sale, dividend or fee, dated today or earlier. Amounts are typed as positive numbers. The **Activity** list under the holdings shows them newest first, and each can be edited or deleted. A purchase can only have its note changed.
  - A sale takes its units out of the position at average cost: from everything held that day, in proportion. The result is the same whatever order things are recorded in, and deleting the sale puts the units back exactly. A position sold out is no longer listed, but its history is kept.
  - Cash is a position in the account. A sale's proceeds go into it by default, so selling doesn't change what the account is worth; other activity can add to it or take from it. It can't go below zero.
  - Deleting an activity undoes what it did. Folio refuses, and says why, when later sales or spending depend on it. If a holdings import or an overwrite replaces a position, its earlier sales stay as records and no longer change it.
- **Import Holdings from a Broker Export**:
  - On **Import** (or **Investments → Import holdings**), drop a broker holdings export, such as an RBC Direct Investing *Holdings* CSV. Folio recognises it as a snapshot of one account, not a list of transactions.
  - **Several files at once:** they are reviewed one after another, in name order. The screen says which one you are on and what comes next ("File 1 of 3 · 2 more after this"), and names any file it couldn't read. **Skip this file** leaves one out and keeps the rest; **Cancel** asks first while others are waiting. Accounts already imported stay.
  - **Matching the account:** the account is matched to an existing investment or registered account by the last four digits of its number. If none matches, the preview proposes a new account with the type taken from the file (TFSA, RRSP, RESP, and so on). Only investment and registered accounts can be chosen.
  - **The preview shows:**
    - each position as **New**, **Changed** (with the quantity before), or **Unchanged**;
    - the uninvested cash, with other currencies converted at the file's own exchange rate;
    - the total Folio will value the account at, next to the file's own total. A cent of rounding per line still counts as a match. Positions in another currency are listed in it and converted in the total at the file's rate.
  - **What the import does:**
    - It sets each position to the file's quantity and book cost. An unchanged position keeps its lots and their purchase dates. A changed one gets a single lot dated the export day. A position in another currency has its book cost converted once, at the file's exchange rate (or the stored one); without either, the import is refused.
    - The file's last prices are recorded for that day. A price you typed in, or one already fetched for the day, is kept. Later quote refreshes take over from the imported prices.
    - The file names a ticker without its exchange, and one ticker can be listed in two countries. A refresh therefore compares each listing with the imported price, converted to the same currency, and passes over one that is more than twice or less than half of it. If none fits, the imported price stays and the refresh says why.
    - Cash becomes a **Cash** position valued at face value. It is never quoted.
  - Positions Folio holds that the file doesn't list (for example ones you sold) are shown separately. They are removed only if you tick them.
- **Dual Performance Analytics**:
  - **Time-Weighted Return (TWR)**: Measures investment selection performance independent of cash flow timing.
  - **Money-Weighted Return (MWR / XIRR)**: Measures your actual portfolio return including the timing and magnitude of your deposits and withdrawals.
  - Reported across 1M, 3M, YTD, 1Y, and all-time windows.
  - Each date is valued with what the account held then: the lots bought by that day, less sales, plus the cash a contribution was before it was invested. A purchase that no recorded contribution, sale or dividend covers counts as money put in that day, so adding positions by hand is enough to get returns; the page says how much was counted that way. A return shows as a dash when the records don't settle it: contributed money that was never spent, a contribution dated just after the purchase it may have paid for, a sale without its activity, no price on or before the date, or a position a holdings import dated to the export day. Periods starting after the gap are unaffected.
- **Capital vs. Growth Breakdown**:
  - Distinguishes cumulative net contributions from market appreciation. Purchases without a recorded contribution count as money added; when nothing is recorded and the history is unknown (after a holdings import, for example), what the holdings cost is used.
- **Holdings-First Layout and Charts**:
  - A ticker strip across the top shows each holding's latest price and the day's change. It updates only with a quote refresh, pauses on hover or focus, and stands still with reduced motion or fewer than three holdings.
  - The market value, unrealized gain, money added and market growth tiles follow, then the holdings, largest position first, with each position's weight in the portfolio.
  - Returns follow, with the period table charted as time-weighted vs money-weighted bars.
  - Allocation is shown by position (positions under 3% grouped as Other) and by asset class, alongside unrealized gain or loss per position and contributions vs growth.
- **Projection with Error Bands** (collapsed until opened):
  - Projects one account 5, 10, 20 or 30 years ahead from its own month-end history, valued with today's holdings so deposits never count as growth (`GET /api/investments/return-history`).
  - 1,000 simulated paths drawn from the account's monthly return and volatility; the chart shades the middle 50% and 80% of outcomes around the median, with the monthly contribution (defaulting to the past year's average) adjustable.
  - Needs at least 6 months of price history. Past returns don't predict future results, and the panel says so.

---

### 7. Exact Minor-Unit Money Architecture

- All monetary values are stored in the database as exact integer minor units (**cents**).
- Eliminates floating-point rounding errors (`0.1 + 0.2 = 0.30000000000000004`) across loan amortization schedules, budget balances, and transaction totals.
- The HTTP API accepts and emits decimal dollars for seamless integration.
- **Number format preferences** (Appearance → Numbers and currency, saved per device): presets for English Canada (`$1,234.56`), French Canada (`1 234,56 $`) and accounting (`($1,234.56)`), or a custom mix of negative style (minus or brackets), thousands separator (comma, period, space, apostrophe, none), decimal mark, and dollar sign before or after the amount. Charts, tables and month names follow the chosen style.

---

### 8. Interactive Ledger & Transfer Pairing

- Three layouts, one for each screen size. Nothing scrolls sideways at any size: text wraps, and tables hide or fold columns instead.
  - **Phone** (narrower than 768px): bottom tabs and larger type. Every tap target is at least 44px, and fields are 16px so iOS does not zoom into them. Rows are read-only cards that show their full details, wrapped over several lines. Tap a ledger entry, budget category, account, goal, holding, rule or household member to open a sheet with its details and its actions (edit, split, rollover, view transactions, delete). To change several ledger entries at once, turn on **Bulk edit**. Dialogs open as sheets from the bottom of the screen.
  - **Tablet** (768–1023px): the desktop tables and inline actions, with the navigation starting as an icon rail so the content has room. Touch screens get slightly larger buttons.
  - **Desktop**: the full tables. The navigation rail can be collapsed to icons only, and that choice is saved per device.
- Four type styles (Appearance → Type style, saved per device): **Broadsheet** (default; Source Sans 3 with Newsreader serif headlines), **Modern** (Inter), **Friendly** (Figtree), and **Terminal** (IBM Plex with monospaced figures). Amounts always use tabular figures so they align in columns, and charts follow the chosen style. The fonts ship with the app, so pages load nothing from other sites and the first paint never waits on a font server.
- **Your avatar** (sidebar, or the phone header and menu): pick an emblem from Folio's line icons in one of eight tints, or a drawing made from your email: a **card stack** from the Folio icon, a banknote **guilloché rosette**, or a rising **hollow-candle** chart. **Roll** deals random versions of any drawing. Avatars are drawn in the browser in your theme's colours, nothing is uploaded, and only the choice (never your email) is saved with your appearance settings. Until you choose, you get a card stack from your email.
- Ten colour themes, each in light and dark: Folio Emerald (default; warm umber and cream paper), Bloomberg Terminal, Editorial, Catppuccin, Nord, Gruvbox, Tokyo Night, Dracula, **Campbell** (the Windows console's PowerShell blue with the Campbell terminal colours) and **High contrast** (black and white with bold colours, every label at 7:1 or more, clear borders and a heavy focus ring; chosen automatically on a new device set to ask for more contrast). In every theme, body, secondary and muted text meet WCAG AAA (7:1) on every background they sit on, so supporting text is never greyed out; accent and gain/loss colours meet at least AA (4.5:1). A test checks it; where a published palette fell short, only its lightness was adjusted.
- **Finding transactions**: search payees, notes and amounts. An amount (`78.40`, `$1,234.56`, `1 234,56`) finds that exact size, money in or out, including a single part of a split; a whole number such as `78` means 78.00. Filter by account, category, person and [tag](#9-tags), or open **Filters** for a date range (this or last month, this or last year, or your own dates), uncategorized only, and an amount range. Sort by date, payee or amount from the column headers or the Filters window. Filters and sort order are kept in the page address, so Back, refresh and bookmarks work; search text and amounts stay in the browser tab and never appear in the address.
- **Linking transfers by hand**: on an unlinked row, **Link as transfer** lists transactions in other accounts with the exact opposite amount within 14 days, closest first. **Unlink transfer** undoes a pairing. Neither is offered in closed years or to people who can only view.
- Multi-split transactions (e.g. mortgage payment split between principal, interest, and escrow).
- **Automated Transfer Pairing**: Identifies offsetting transactions between accounts (e.g. Chequing debit and Visa credit), linking them via `transfer_transaction_id` so they do not artificially inflate income or expenses. Editing one side so the two no longer offset unlinks them, unless the other side is in a closed year: then the edit is refused.
- Inline category editing, merchant pattern rules creation, and batch categorization.
- **Closed years** (Ledger > Closed years): once a year is over, an owner can close it. Its transactions are then locked: they cannot be added, changed, deleted or moved in or out of the year, by anyone or anything. Rule application, auto-classification and transfer pairing pass over them, imports skip rows dated in a closed year and say how many, and the ledger shows a lock instead of the edit buttons. Closing a year also locks every year before it. A change to transactions still being saved at that moment is refused rather than left out of the archive, so closing takes a couple of seconds longer. Closing writes a read-only archive of the year: a SQLite file with that year's transactions, splits, budgets and month-end balances, plus the accounts, categories and household members they refer to. It does not include tags or [receipts](#10-receipts); those stay in the app, locked with their year. It is compressed and checksummed and kept in long-term storage. Anyone can download an archive, and an owner can reopen a closed year, which keeps its archive, but only the most recent one: reopen later years first. Nothing is removed from the live database.
- **Export to a spreadsheet**: **Export** on the Ledger saves everything the current filters match, not only the page on screen, as a CSV file in the same order. A split transaction gets one row per part, so sums by category are right. Text a spreadsheet would run as a formula is written as plain text. Anyone who can sign in can export what they can see; see [Limits](#limits) for the largest file.
- **Reconcile with a statement** (Ledger or Accounts > Reconcile): choose a chequing, savings, cash, credit card or line of credit account, enter the statement's date and closing balance, and tick what is on it. When the difference is exactly zero, **Finish** marks those transactions as reconciled and records the statement. What you leave unticked, such as a cheque not cashed yet, is offered again next time.
  - The first list starts about two months before the statement date; **Show earlier transactions** goes back a year at a time. Older transactions left out are taken as already on earlier statements.
  - Reconciling never changes a balance, and there is no way to force a difference to zero.
  - Changing the amount, date or account of a reconciled transaction asks first, and the transaction then needs reconciling again. Its payee, category, tags and notes can be changed freely.
  - Transactions in a closed year count towards the balance but aren't marked, because the year is locked.

---

### 9. Tags

- Tags label transactions across categories: a trip, a renovation, a tax claim. A transaction can carry up to 20, and the ledger can be filtered by tag.
- Names are unique, ignoring case and extra spaces, so "Trip" and "trip" are one tag.
- Once a year is closed, the tags on its transactions can't be changed, and a tag used there can't be deleted.
- Tag names are visible to everyone in the household, so don't put anything private in one. Which transactions carry a tag follows the same [account privacy](#2-canadian-personal-finance--household-collaboration) as the transactions themselves.

---

### 10. Receipts

- Attach photos or PDFs (JPEG, PNG, WebP or PDF) to a transaction, up to 10 per transaction. Each file is limited by `FOLIO_MAX_UPLOAD_MB` (25 MB by default, 4 MB on AWS; see [Limits](#limits)).
- **Photos are made smaller first**: the browser turns each photo upright and saves it as a JPEG of at most 2,000 pixels on its longest side, still easy to read. The original isn't sent or kept, and its hidden details, such as where it was taken, are left behind. PDFs are kept as they are.
- **Reading**: once a receipt is saved, Folio reads its text and shows the total, date and taxes (GST, HST, QST or PST) it finds. A figure it isn't sure of is left blank. Receipts added earlier have a **Make searchable** button. If reading fails the receipt is still saved, and **Try again** repeats it.
- **What it's used for**: the ledger's search also looks in receipts, from 3 characters, ignoring case and accents. **Export CSV** follows the same search and lists each transaction's receipt file names in a last column. If the receipts don't match the transaction's amount, Folio says so and changes nothing. If the transaction has no category, Folio may suggest one from the receipt, using only the local tiers of the classification engine; nothing is set until you accept it and save.
- **Where they are read**: a PDF that contains text is read inside Folio. Photos and scanned PDFs (first 3 pages) are sent to Amazon Textract in the stack's own region when `FOLIO_RECEIPT_READING` is on, the default on AWS. Docker and local installs leave it off unless you turn it on and supply AWS credentials allowed to call `textract:DetectDocumentText`.
- **Privacy**: a receipt, and the text read from it, is seen only by people who can see its transaction. Files are always served through the app, which checks that first; there are no public links.
- **Closed years**: once a transaction's year is closed, receipts can't be added to it, deleted from it or newly read. You can still open them, and search those already read. The year's archive doesn't include them.
- Deleting a transaction or an account deletes its receipts.
- **Where they are kept**: under `receipts/` in the private S3 bucket on AWS (Standard storage), and in `FOLIO_DATA_DIR/receipts` (by default `backend/data/receipts`) on Docker and local installs. Backups made with **Download backup** or `export` include the files; AWS Backup doesn't. See [Backups & Restore](#backups--restore).

---

### 11. Reports

- Spending or income over any dates, grouped by category, payee, person, account or [tag](#9-tags), and narrowed by account, category, person or tag. The choices are kept in the address, so a report can be bookmarked.
- Compared with the same dates a year earlier (the default), the period just before, or nothing, with a chart by month. *This year* and *This month* end today, so both sides cover as many days.
- Refunds lower their category and transfers between accounts are left out. A transaction with two tags counts in both, so the tags add up to more than the total.
- Each group opens its transactions in the ledger. The ledger can list more than the report counts there: it also shows transfers and money in the other direction.
- Reports cover only accounts you can see in detail. The dashboard also counts accounts others share as totals only, so its figures can be higher.

---

### 12. Built-in Canadian Demo Dataset

Folio includes a comprehensive Canadian household demo dataset that can be loaded on first launch or generated via `POST /api/maintenance/seed-demo-data`:

- **Household Members**: Michael (Self) & Sarah (Partner).
- **7 Canadian Accounts**: RBC Joint Chequing, EQ Bank Emergency HISA, Wealthsimple TFSA, TD Direct Investing RRSP, RBC Avion Visa Infinite, Desjardins Fixed Mortgage, and Toyota Financial Auto Loan.
- **150+ Realistic Ledger Entries**: Spread across the past 90 days with dynamic relative dates, paired transfers, mortgage splits, and bi-weekly payrolls.
- **20 Curated Uncategorized Showcase Transactions**: Recent transactions explicitly curated to demonstrate each tier of the auto-classification engine (Tier 1 rules, Tier 2 historical learning, Tier 3 Canadian heuristics, and Tier 4 Bedrock recourse).
- **Net Worth History**: 6 months of reconstructed daily balance snapshots for immediate trend visualization.

---

## Accessibility

Folio is meant to work without a mouse, with a screen reader, and for people who need more contrast or less motion.

- **Keyboard**: everything can be done from the keyboard, including importing a statement. Dialogs open with focus inside, close with Escape, and return focus to the button that opened them. A skip link comes first on every page, and focus moves to the new page when you change views.
- **Screen readers**: buttons and fields have labels, errors appear next to the field, and charts carry a plain-language description of what they show.
- **Motion**: animation, including the ticker strip, stops when your device asks for reduced motion.
- **No sideways scrolling**: text wraps and tables fold columns instead of clipping or scrolling. A test guards this.
- **Contrast**: text meets WCAG AA or better in every theme, light and dark, including text on tinted banners. A test checks it. The High contrast theme goes further (see [Interactive Ledger](#8-interactive-ledger--transfer-pairing)).
- **Expense or income**: amounts are entered as a positive number with an **Expense / Income** switch, so nobody has to type a minus sign.
- **Checked on every change**: the lint step of `test.ps1` flags missing labels, bad ARIA and click handlers with no keyboard equivalent (see [Running Automated Tests](#running-automated-tests)).

---

## Architecture

Folio uses a unified deployment model. The React 19 PWA is compiled in a multi-stage Docker build and served directly by FastAPI on port 8000, so the app and its API share one origin and need no CORS. On AWS, a CloudFront distribution sits in front of the Lambda Function URL and is the only supported entry point.

```mermaid
flowchart LR
    User[Client: Desktop / Mobile PWA] -->|HTTPS| CF[Amazon CloudFront<br/>/assets/* cached at the edge<br/>/api/* not cached]
    CF -->|X-Folio-Origin-Verify header| FURL[Lambda Function URL<br/>alias: live]
    FURL --> LWA[AWS Lambda + Web Adapter<br/>FastAPI + Embedded React 19 PWA<br/>ARM64 Graviton2]
    LWA <-->|IAM-token TLS connection| DB[(Aurora DSQL<br/>serverless PostgreSQL, ca-central-1)]
    LWA <-->|Closed-year archives, receipts| S3[(Amazon S3<br/>private bucket)]
    BK[AWS Backup<br/>daily, 14 days] -.-> DB
    LWA -->|Session + origin secrets at startup| SM[(AWS Secrets Manager)]
    LWA -->|Sign-In / JWKS / TOTP MFA| COG[(AWS Cognito<br/>Invite-Only User Pool, Plus tier)]
    LWA -.->|Receipt photos| TX[(Amazon Textract<br/>same region)]
    LWA -.->|Optional Recourse| BR[(AWS Bedrock<br/>Amazon Nova Micro)]
```

### Performance Notes

- Statement imports, auto-classification and transfer linking work in batches: rules, categories and categorisation history are loaded once per request rather than once per row. A 300-row statement previews in about a second on a vault with 50,000 transactions.
- The import preview matches transfers for the whole statement in one query rather than one per row, and applies rules compiled once per batch. Payee history lookups use an index, so classification stays quick on a large ledger.
- Editing a transaction moves the account balance by the change instead of re-adding its whole history. Account privacy is worked out once per request.
- Cold starts are shorter: the image ships precompiled Python bytecode, the AWS client library and Alembic load only when needed (Alembic only when the database revision differs from `HEAD_REVISION`), and the app asks for its data directly when a session exists.
- Read requests skip the write-retry buffering, which only holds the body of requests it may need to replay. The rules list loads 200 at a time.
- The frontend loads each view (dashboard, ledger, ingestion, loans, investments and so on) and its charts on demand, so the first page load only fetches what it shows.

### Installing the App & Updates

Folio is an installable Progressive Web App with its own icon (a wallet with cards, in the Folio Emerald palette).

- **Android (Chrome, Edge, Samsung Internet):** open Folio, then use **Install app** from the browser menu. The home-screen icon adapts to the launcher's shape.
- **iPhone and iPad (Safari):** Share, then **Add to Home Screen**. Folio opens full screen, clear of the notch and home indicator.
- **Desktop (Chrome, Edge):** the install icon in the address bar, or the browser menu's **Install Folio**. Right-click the installed app's icon for shortcuts to Ledger, Budget and Import; a shortcut brings an open Folio window forward rather than opening a second one. Chrome and Edge show two screenshots of the dashboard (demo data, in `frontend/public/screenshots/`) in the install dialog.

**Updates.** When a new version has been deployed, an **Update available** item appears at the top of the sidebar (and in the mobile header and menu). Select it to reload into the new version: it shows **Updating…** until the page reloads, which takes at most a few seconds even if the new version cannot take over (for example after a hard refresh, or when another Folio window already switched). After a hard refresh the page is already the newest version, so the item does not appear and the new version quietly takes over for the next visit. Folio never reloads on its own while you are signed in, so nothing you are in the middle of is lost. An open or installed app checks for a new version every hour and each time you return to it; on the sign-in screen a waiting update is applied straight away.

**Changing the icon.** The sources are `frontend/public/folio-icon.svg` (rounded tile: favicon and app icons) and `frontend/icons/folio-icon-maskable.svg` (full-bleed square with the mark inside the maskable safe zone: Android adaptive icons and the iOS home screen). After editing either, run `npm run generate-icons` in `frontend/` and commit the PNGs and `favicon.ico` it writes to `frontend/public/`. Builds use the committed files, so CI and Docker do not need the image toolchain.

---

## Quick Start (Local Development)

### Prerequisites

- **uv** (`winget install astral-sh.uv` — manages Python 3.15 and the backend virtual environment automatically)
- **Python 3.15** (used in CI, container image, and local development)
- **Node.js 26 LTS** and **npm** (used in CI and the container image)
- **Docker** (Docker Desktop on Windows): the local database is PostgreSQL 16 in a container

### 1-Command Local Launcher

Launch both the FastAPI backend and Vite frontend with hot-reloading:

```powershell
.\dev.ps1
```

This starts the local database (the `db` service in `docker-compose.yml`: PostgreSQL 16 on `127.0.0.1:5433`, data in the `folio-db` Docker volume), syncs the Python virtual environment with `uv`, installs frontend dependencies if needed, starts the backend on `http://localhost:8000`, the frontend on `http://localhost:5173`, and opens your browser. The backend creates and migrates the schema on first start.

### First Run: Master Passphrase Vault

There is no default password. Authentication is fail-closed, so with nothing configured the app starts normally and rejects API requests.

On first run, `dev.ps1` prompts for a master passphrase, bcrypt-hashes it locally, and writes only the hash to `backend/.env` (gitignored). Subsequent runs pick it up automatically.

```powershell
.\dev.ps1 -SetPassword   # Change the local master passphrase
.\dev.ps1 -Clean         # Wipe database, uploads, archives and receipts to start fresh (passphrase is preserved)
```

To generate a bcrypt hash manually:

```powershell
"your passphrase" | uv run --directory backend python scripts\hash_password.py
```

If the backend starts with no passphrase configured (for example a fresh Docker container), the web app offers a one-time setup through `POST /api/auth/setup`. The bcrypt hash is written to `data/.folio_master_hash` (mode 0600) in the data directory (`FOLIO_DATA_DIR`) and loaded on later starts while `FOLIO_MASTER_PASSWORD_HASH` is unset, so a restart does not reopen setup. Setup is refused in production mode (on AWS Lambda, or when `FOLIO_ENV` is `prod` or `production`).

The session signing key works the same way: when `FOLIO_SECRET_KEY` is unset, a random key is generated once into `data/.folio_secret_key`, so sessions survive restarts. Production mode refuses to start on a generated key when local (non-Cognito) sign-in is in use.

### Database Migrations & Maintenance

The schema is managed by Alembic.

- History starts at a single baseline revision (`0001_baseline`) that creates the whole schema; later changes are new revisions on top of it. A vault file from the last release that kept the database in SQLite (revision `0001`) has the same tables as an export: compress it with `scripts/vault_zstd.py compress` and load it with `python -m app.cli import` (see [Backups & Restore](#backups--restore)).
- **Local and Docker** installs migrate on startup. Each revision runs in its own transaction, so a failed upgrade rolls back.
- **AWS** never migrates from the running app. `deploy.ps1` runs `python -m app.cli migrate` from your machine, signed in to the database as its admin role: before `sam deploy` when the stack already has a database, right after it on a first deploy. The app's own database role (`folio_app`) can read and write rows but cannot change the schema; a Lambda instance that finds the database behind its code refuses to start.
- **A migration must keep the running release working**, because that release serves from the newer schema until the deploy finishes, and again after a rollback. Add nullable columns, tables and indexes; drop or tighten things in a later release, once no deployed version uses them. The running release can also write rows after a backfill has passed, so new code must cope with a row that was not backfilled.
- **An interrupted migration is resumed by running it again.** On the serverless database every statement commits on its own and is retried when it conflicts with another change. A rerun repeats the unfinished revision, skipping what already exists or is already gone. Schema operations through `op` do this by themselves; data steps must change nothing when repeated (use `op.execute`, or `execute_in_batches` in `backend/app/core/migration_steps.py` for tables that can hold thousands of rows). `tests/test_migration_resume.py` stops every revision part way and checks that the rerun gives the same result.
- **Indexes are checked.** They are built in the background on the serverless database, so a revision is recorded only once its indexes are valid, and `migrate` fails with the index name, the reason and the statements to rebuild it if one is not. A failed index of an unfinished revision is dropped and rebuilt on the next run; if duplicate rows caused the failure, remove them first.
- If the database is at a revision this build does not know (a newer build already migrated it), the app logs a warning and skips migrating rather than attempting a downgrade.
- Revisions since the baseline include `0007` (balance anchor, see Starting Balances), `0008` (`fx_rates`, stored exchange rates), `0009` (ledger indexes, including the member filter), `0012` (`sign_in_attempts`, see Login & MFA Rate Limiting) and `0013` (`account_valuations`, see Net Worth History).
- Startup compares the database's revision with `HEAD_REVISION` in `backend/app/core/migrations.py` and loads Alembic only when they differ, which keeps cold starts fast. **A new revision must bump `HEAD_REVISION`**; a test fails until it matches Alembic's head.

```powershell
cd backend
uv run alembic current           # Show applied revision
uv run python -m app.cli migrate # Apply pending migrations and seed default categories and rules
```

One-shot maintenance operations for existing installations:

```
POST /api/maintenance/seed-demo-data?force=true      # Seed Canadian demo dataset (disabled in production)
POST /api/maintenance/backfill-snapshots?months=24   # Record past balances for accounts the net worth chart can't work out (disabled in production)
POST /api/maintenance/detect-transfers               # Pair historical transfers
```

`seed-demo-data` and `backfill-snapshots` overwrite or reconstruct data, so they return `403` in production mode (on AWS Lambda, or when `FOLIO_ENV` is `prod` or `production`).

### Updating the Comparison Figures

The figures behind **Where you stand** are in `backend/app/services/comparison/data/statcan.json` and ship with the app, which never downloads them itself. When Statistics Canada publishes newer ones (household accounts every quarter, the Survey of Financial Security every few years), rebuild the file, review the diff and commit it:

```powershell
cd backend
uv run python scripts/update_comparison_data.py                    # Download the three tables and rebuild the file
uv run python scripts/update_comparison_data.py --from C:\path\zips # Use zips already downloaded
```

The same tables always give the same file. If a table's labels, units or symbols have changed, the script stops and leaves the file as it was. `tests/test_comparison.py` checks a few published values, so update those too.

---

## Running Automated Tests

Run the complete 4-step automated test suite (Backend Pytest, Frontend Vitest with `happy-dom`, Frontend Lint, then TypeScript typecheck & production build) in 1 command:

```powershell
.\test.ps1
```

**Lint** (`npm run lint` in `frontend/`) runs oxlint with the `jsx-a11y` accessibility rules and the React hooks rules, configured in `frontend/.oxlintrc.json`. Warnings fail the run. oxlint is used instead of ESLint because ESLint's accessibility plugin and TypeScript parser do not support ESLint 10 and TypeScript 7 yet.

Two guard tests keep regressions out: `frontend/src/test/noHorizontalScroll.test.ts` fails if a style could make a page scroll sideways or clip text, and `frontend/src/theme/contrast.test.ts` checks WCAG contrast in every theme, light and dark, including the tinted banners.

The backend tests run against the `folio_test` database in the local Postgres container (`test.ps1` starts it; the container's first start creates that database). Each test runs inside a transaction that is rolled back, so tests never see each other's data or your development data. Point `FOLIO_TEST_DATABASE_URL` at another server to use it instead; CI uses a Postgres service container.

---

## CI/CD & Automated Security

Folio includes automated GitHub Actions workflows. Every third-party action is pinned to a full commit SHA (with the version in a comment).

- **Continuous Integration ([`.github/workflows/ci.yml`](.github/workflows/ci.yml))**: Runs on every commit:
  - Backend: Pytest suite against a PostgreSQL 16 service container.
  - Frontend: Vitest suite, `tsc -b`, and the Vite production build.
  - Infrastructure: `sam validate --lint`, `cfn-lint`, and Checkov against `template.yaml`.
  - Container: builds the Docker image for `linux/arm64` (the Lambda architecture) without pushing it.
- **CodeQL Security Analysis ([`.github/workflows/codeql.yml`](.github/workflows/codeql.yml))**: Static application security testing (SAST) for Python and TypeScript, on pushes and pull requests to `main` and weekly.
- **Gitleaks Secret Scanner ([`.github/workflows/secret-scan.yml`](.github/workflows/secret-scan.yml))**: Scans commits for exposed secrets, tokens, or private keys. Reviewed false positives are listed by fingerprint in [`.gitleaksignore`](.gitleaksignore).
- **Dependabot ([`.github/dependabot.yml`](.github/dependabot.yml))**: Grouped weekly updates for `uv` and `npm`, weekly updates for Dockerfile base images (`docker`), and grouped monthly updates for GitHub Actions. Python minor upgrades of the base image and python-dateutil major upgrades (capped by botocore, which accepts dateutil 4 from 1.45) are ignored and taken deliberately.
- **Branch rules**: `main` requires a pull request and five passing checks: Backend Tests, Frontend Tests & Typecheck, Infrastructure Lint, Docker Image Build and Gitleaks. Repository admins can bypass.

---

## Docker Compose Setup

Run the unified build (FastAPI + embedded PWA, with PostgreSQL 16 in a second container):

```powershell
docker compose up --build
```

Access the application at `http://localhost:8000`.

- **Network**: The port is published on `127.0.0.1` only. To reach the app from other devices on your network, change the mapping in `docker-compose.yml` to `"8000:8000"`.
- **Data**: the database lives in the `folio-db` Docker volume. `./backend/data` is mounted at `/app/data` and holds uploads, receipts, closed-year archives, the generated session key (`.folio_secret_key`) and, if you used the setup screen, `.folio_master_hash`. Set `FOLIO_DB_PASSWORD` (in a `.env` file next to `docker-compose.yml`) before the first start to use a database password other than the development default; the database port is published on `127.0.0.1` only.
- **Authentication**: Set `FOLIO_MASTER_PASSWORD_HASH` (for example in a `.env` file next to `docker-compose.yml`), or leave it unset and use the one-time setup screen.
- **Session key**: `FOLIO_SECRET_KEY` is optional in development; a random key is generated into `backend/data/.folio_secret_key`. It is required when `FOLIO_ENV` is `prod` or `production`.
- **Origin check**: `FOLIO_ORIGIN_VERIFY_SECRET` is optional. Set it only if a reverse proxy in front of the container injects a matching `X-Folio-Origin-Verify` header; every request without it is then rejected with `403`.
- **Local development only**: Docker Compose is for running Folio on your own machine and never talks to AWS storage. If `S3_BUCKET_NAME` is set outside Lambda it is ignored and a warning is logged. To move a household between Docker and AWS, export and import it (see [Backups & Restore](#backups--restore)).
- **Health**: The image defines a `HEALTHCHECK`, and Compose a matching `healthcheck`, that calls `GET /api/health` every 30 seconds. The endpoint runs a trivial database query and returns `503` when the database does not answer.

---

## Security & Zero-Trust Architecture

Folio implements a defense-in-depth security model for hosting financial data:

- **Dual-Auth Identity Engine**:
  - **AWS Cognito User Pool (Production Cloud)**: RS256-only OpenID Connect / JWKS validation with strict `token_use` + `client_id`/`aud` binding (no HS256 fallback in Cognito mode), invite-only user provisioning (`AllowAdminCreateUserOnly: true`), 20-character passphrases, mandatory **TOTP Software Token MFA** (`MfaConfiguration: ON`), **WebAuthn Passkeys** (`FactorConfiguration: MULTI_FACTOR_WITH_USER_VERIFICATION`, `UserVerification: required`) for single-step biometric/PIN sign-in that satisfies MFA, 60-minute access and ID tokens with 30-day refresh tokens, token revocation on sign-out (the refresh token too, even when the access token has expired; if that fails, the person stays signed in and is asked to try again), `HttpOnly` / `SameSite=Lax` / `Secure` access and refresh cookies, and unsigned public-client Cognito API calls (requiring zero Cognito IAM permissions on the Lambda role).
  - **Cognito threat protection**: The pool is on the Plus tier with threat protection enforced. Sign-ins and password changes using known-compromised credentials are blocked. Medium- and high-risk sign-ins are escalated to MFA rather than blocked, because sign-in is proxied through Lambda and Cognito therefore sees AWS IP addresses rather than the user's; a block action could lock the owner out. The pool has deletion protection on and is retained when the stack is deleted.
  - **Master Passphrase Vault (Local / Docker / `-DisableCognito`)**: Protected by bcrypt hashing, constant-time comparisons (`secrets.compare_digest`), and signed `HttpOnly`, `SameSite=Lax`, `Secure` HS256 JWT session cookies. A session lasts 7 days from the last visit (it is renewed at most once a day while in use), and changing the passphrase signs out every existing session.
- **Secrets in Secrets Manager**: On AWS the session signing key and the origin-verify value are generated by the template in AWS Secrets Manager. Lambda's environment holds only their ARNs (`FOLIO_SESSION_SECRET_ARN`, `FOLIO_ORIGIN_SECRET_ARN`) and the app reads the values at startup, failing to start if it cannot. The master passphrase is only ever sent as a bcrypt hash (`MasterPasswordHash`, a `NoEcho` parameter).
- **Fail-Fast Production Validation**: In production mode (every AWS Lambda stack, including `qa` or `staging`, and any install with `FOLIO_ENV` set to `prod` or `production`), the app refuses to start with a generated session key (when local sign-in is enabled) or a plaintext `FOLIO_MASTER_PASSWORD`.
- **Production Hardening**: In production mode the OpenAPI schema and the Swagger/ReDoc pages are not served, CORS allows no origins unless `FOLIO_CORS_ORIGINS` (`AllowedOrigin`) is set, `/api/auth/setup` is refused, and the destructive maintenance endpoints (`seed-demo-data`, `backfill-snapshots`) return `403`. The default CloudFront deployment is same-origin and needs no CORS.
- **Login & MFA Rate Limiting**: Sliding-window rate limiter (8 failed attempts per 5 minutes per client) across `/api/auth/login`, `/api/auth/cognito/login`, `/api/auth/cognito/challenge`, `/api/auth/cognito/passkey/begin`, and `/api/auth/cognito/passkey/complete`. Behind CloudFront the client is identified by the `CloudFront-Viewer-Address` header; `X-Forwarded-For` is never trusted. IPv6 clients are counted by their /64 network, since one connection can use any address in it. Only a completed sign-in clears the count: a correct passphrase that still needs an authenticator code does not. The counters are held per instance, so with several Lambda instances the effective ceiling for Cognito sign-ins is multiplied by the instance count. This is an accepted limitation: Cognito has its own throttling and threat protection, and the budget alarm bounds cost. The master passphrase has no such backstop, so `/api/auth/login` also counts attempts in the database (`sign_in_attempts`), and its ceiling holds across instances and restarts.
- **Linear-Time User-Supplied Regex**: Categorization rules accepting regular expressions run on a linear-time regex engine (RE2), so no pattern can backtrack catastrophically (ReDoS). Patterns are at most 255 characters; features that need backtracking (back-references, look-ahead/look-behind) are refused when the rule is saved. `\w`, `\d` and `\s` match ASCII only: spell out accented letters (e.g. `[éè]`) where needed.
- **Edge Origin Verification**: CloudFront adds an `X-Folio-Origin-Verify` header whose value comes from a template-generated Secrets Manager secret. The app rejects every request without it with `403`, so the raw Lambda Function URL cannot be used directly. The only exception is the local health probe from the Lambda Web Adapter or Docker. The value is visible to anyone who can call `cloudfront:GetDistributionConfig` on the distribution, so treat that permission as sensitive. A stronger alternative, not yet used, is CloudFront Origin Access Control with an `AWS_IAM` Function URL, which removes the shared secret; it requires CloudFront to sign request bodies (an `x-amz-content-sha256` header on every POST/PUT), so it is a larger change.
- **Security Headers**: Defined once in [`backend/app/core/security_headers.py`](backend/app/core/security_headers.py) and sent by the app on every response, including errors:
  - `Content-Security-Policy`: scripts, stylesheets, fonts, images and API calls from the app's own origin only (images may also be `data:`/`blob:`; inline style attributes are allowed for the charts, `<style>` elements are not). Sign-in goes through the app's `/api/auth` routes, so the browser never contacts the identity service directly. No plugins, no frames, `frame-ancestors 'none'`. In production it also adds `upgrade-insecure-requests`.
  - `Strict-Transport-Security: max-age=63072000; includeSubDomains`, in production only, so local Docker over `http://localhost` is unaffected.
  - `Permissions-Policy` denying camera, microphone, geolocation, payment, USB, Bluetooth, sensors, fullscreen, `unload` and the other powerful features; only `clipboard-write` (for copying the TOTP secret) and `publickey-credentials-create` / `publickey-credentials-get` (for WebAuthn passkeys on `(self)`) are allowed. It lists only features Chrome and Edge recognize, so the browser console stays quiet; the retired ad-targeting features (Topics, Protected Audience, Attribution Reporting) are left out because nothing here could use them.
  - `X-Robots-Tag: noindex, nofollow`, and `/robots.txt` disallows everything: a private household app has nothing for search engines or AI crawlers. A request for a file that is not part of the app (`/llms.txt`, `/.well-known/...`) is a plain `404`, not the app shell.
  - `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, and `X-XSS-Protection: 0` (the legacy filter is disabled, as current guidance recommends).
  - `Cache-Control: no-store` on every `/api` response, so financial data is never kept in browser or proxy caches. The content-hashed files under `/assets` are `public, max-age=31536000, immutable` (a changed file gets a new name); the page itself, the service worker and the manifest are `no-cache`, so a deploy is seen at once.
  - No `Server` header. `Cross-Origin-Embedder-Policy` is deliberately not sent: nothing needs cross-origin isolation.
  - On AWS, a CloudFront response headers policy mirrors these values. It always adds HSTS, and fills in the other headers only where the app did not answer (for example a CloudFront error page). The CSP comes from the app only.
- **Structured Logs**: Every request writes one JSON access line (`folio.access`: method, path without the query string, status, duration, request ID, client IP). Uvicorn's startup and error lines are JSON too, and `GET`/`HEAD` both work on `/` and `/api/health`.
- **Database access**: The database has no password. The function connects to the Aurora DSQL endpoint over TLS with a short-lived IAM authentication token as the `folio_app` role, which may read and write rows but not change the schema; `deploy.ps1` maps that role to the function's IAM role. The cluster has deletion protection on and is retained when the stack is deleted.
- **S3 Bucket Protection**: The bucket for archives and receipts blocks all public access, enforces bucket-owner object ownership (`BucketOwnerEnforced`, ACLs disabled), encrypts objects with SSE-S3 (`AES256`), keeps versions, and has a bucket policy that denies any request not made over TLS. Nothing in it is public: archives and receipts are read and served by the app after its own permission checks.
- **Least-Privilege IAM**: The Lambda role may connect to the stack's own database as a non-admin role (`dsql:DbConnect` on that cluster only), read and write `archives/*` (closed-year archives) and read, write and delete `receipts/*` (receipt files) in the stack's bucket, without permission to list it, and read only the stack's two secrets. With Cognito on, it may create, look up, update (their name), disable, enable, sign out and delete users in the stack's own user pool only, for in-app people management. `textract:DetectDocumentText` is granted only while `EnableReceiptReading` is `true` (it has no resource to narrow it to). `bedrock:InvokeModel` is granted only when `EnableBedrock` is `true`, and only for the configured model or inference profile.
- **Container Non-Root Isolation**: Multi-stage Docker execution runs as an unprivileged `appuser` (UID 1000) with no login shell, which can write only to `/app/data` (the application code is owned by root). Base images are pinned by digest, and the runtime image adds no OS packages (no `curl`, no `sqlite3`; health checks use Python), and the Docker build context excludes `backend/data/`, databases, `.env` files and `samconfig.toml` so no vault data or secrets are baked into the image.

---

## Data Handling

- The database holds financial personal information: payees, amounts, dates, balances, account names and masked account numbers (`*XXXX`). Treat the database, its exports, the archive bucket and any backup copies accordingly.
- Appearance settings (theme, light or dark mode, type style, number format, the collapsed sidebar, your avatar, the accounts hidden from the dashboard, the ledger columns you show, and how the dashboard shows accounts) and what you enter under **About you** are stored per user in the vault, in the `user_preferences` table, so they follow you to any device or browser and are backed up with the vault. They arrive with the rest of the start-up data in one request. Each Cognito user has their own row, keyed by their Cognito user ID; the master passphrase owner has one. The browser also keeps a copy so the sign-in screen opens in your colours, and changes are saved about a second after you stop adjusting them.
- Receipts often show more than the transaction does: card digits, addresses, what was bought. Only people who can see the transaction can see them. On AWS they are kept in the private bucket; a deleted one remains as an old version for 30 days, then is removed (see [Serverless Architecture Highlights](#serverless-architecture-highlights) for reused buckets).
- The text read from receipts is stored in the database, so exports and AWS Backup contain it. Numbers that look like card numbers are removed first. The text is never written to logs or the ledger's CSV, and connected AI apps can find a transaction by it but aren't given it.
- With receipt reading on (the default on AWS), receipt photos and scanned PDFs are sent to Amazon Textract in the stack's region. AWS may keep and use such content to improve its AI services unless your account or organization has an [AI services opt-out policy](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_ai-opt-out.html). To send nothing, deploy with `-EnableReceiptReading:$false`.
- On AWS, uploaded statements are parsed in memory and are not archived: `/tmp` disappears with the instance. Only the parsed transactions are stored in the database. Docker and local installs keep a copy of each uploaded statement in the uploads directory.
- With Bedrock enabled, transactions that the local tiers cannot classify are sent to the configured Bedrock model: raw payee text, amount, currency, account type and date, plus your category names. A cross-region inference profile (for example `us.amazon.nova-micro-v1:0`) may process that data outside `ca-central-1`. If that matters to you, leave Bedrock off (the default) or choose a model that runs in your region.

---

## Limits

- **Upload size**: `FOLIO_MAX_UPLOAD_MB`, 25 MB by default. The SAM template sets it to 4 MB because a Lambda Function URL rejects request payloads above 6 MB and multipart uploads are base64-encoded in the Lambda event, which adds about a third. The upload screen shows the active limit.
- **Downloads**: a CSV export, or the database part of a backup made in the browser, can be up to 100 MB, or 4 MB on AWS, where a response is capped at 6 MB and files are base64-encoded in it. Receipt files are fetched one by one and don't count toward that, but a browser backup is limited to 4 GB in all. A CSV export also stops at 100,000 transactions. Over a limit, export a shorter date range, or make the backup on the command line.
- **Receipts**: JPEG, PNG, WebP or PDF, up to 10 per transaction, each within the upload size above. On AWS a file also has to fit the 6 MB response limit to be downloaded, so a receipt over about 4 MB that was imported from a Docker or local install can't be opened there.
- **PDF statements**: a PDF whose compressed contents expand past 32 MB is refused, so a small upload can't exhaust memory.
- **Reading receipts**: the first 3 pages of a PDF, and up to 20,000 characters. Handwriting, faded print and blurred photos may be read wrongly or not at all.
- **Bedrock classification time**: Bedrock gets at most 20 seconds per request (12-second read timeout, no retries), so a request stays inside the 30-second Lambda and CloudFront limit. Rows Bedrock hasn't answered by then stay uncategorised instead of failing the request.
- **Cognito email**: The pool uses Cognito's default email sender, which is limited to 50 emails per day. That is plenty for household invitations; configure Amazon SES on the user pool if you need more.
- **Statement rows**: Rows that cannot be read are reported in the preview and skipped rather than imported with a guessed date. Identical same-day rows within one statement are kept as separate transactions. Payees and notes longer than the database holds are shortened in the preview.
- **Login rate limit**: Across all instances for the master passphrase, per instance for individual sign-ins, as described under [Security](#security--zero-trust-architecture).

---

## AWS SAM Serverless Deployment

Folio includes a native AWS SAM template (`template.yaml` + `Dockerfile`) that runs the app with the **AWS Lambda Web Adapter** on ARM64 Graviton2, behind an **Amazon CloudFront** distribution, with a **Lambda Function URL** as the origin and an invite-only Cognito User Pool.

### Prerequisites

- **AWS SAM CLI** (`>= 1.159` with `--use-buildkit` support) and **AWS CLI v2** authenticated with permissions to create IAM roles/policies (`iam:CreateRole`, `iam:PutRolePolicy`, `iam:DeleteRole*`; note AWS's built-in `AWSPowerUserAccess` excludes IAM management), plus CloudFront, Secrets Manager, CloudWatch, SNS, AWS Budgets, AWS Backup and `ecr:PutLifecyclePolicy` permissions, `dsql:CreateCluster` / `dsql:DbConnectAdmin` (the deploy step migrates the database as its admin role), `cognito-idp:SetUserPoolMfaConfig`, `cognito-idp:GetUserPoolMfaConfig`, `cognito-idp:DescribeUserPool`, and `cognito-idp:UpdateUserPool` (to configure passkeys and the Relying Party ID on the user pool, and to pause them with `-PausePasskey`), `cloudformation:GetTemplate` (to check whether a deploy changes the user pool) and `cognito-idp:AdminGetUser` / `cognito-idp:AdminCreateUser` when using `-OwnerEmail`, and CloudFormation/DSQL/Backup/S3/ECR/Logs/Cognito/Secrets Manager delete permissions when using `teardown.ps1`. **uv** is also needed on the deploying machine: `deploy.ps1` runs the database migration with it.
- **Docker with Buildx** (builds the static frontend on native `$BUILDPLATFORM` and compiles the runtime image for `linux/arm64` with `BUILDX_NO_DEFAULT_ATTESTATIONS=1` so BuildKit emits a single-platform manifest compatible with AWS Lambda).

### Deploying

```powershell
# Deploy prod with invite-only Cognito, invite the owner, and send alarms + budget alerts by email
.\deploy.ps1 -Environment prod -OwnerEmail you@example.com -AlarmEmail you@example.com

# Invite another household member later (idempotent; existing users are skipped)
.\deploy.ps1 -Environment prod -OwnerEmail member@example.com

# Deploy an isolated QA stack with its own database and archive bucket (folio-vault-qa-<account>-<region>)
.\deploy.ps1 -Environment qa -StackName Folio-QA -OwnerEmail you@example.com

# Or deploy a QA/dev stack in single Master Passphrase mode without Cognito
.\deploy.ps1 -Environment qa -StackName Folio-QA -DisableCognito -MasterPassword (Read-Host -AsSecureString)

# Reuse a retained archive bucket from a previous deployment
.\deploy.ps1 -Environment qa -StackName Folio-QA -ExistingVaultBucket folio-vault-qa-012345678901-ca-central-1

# Enable Bedrock classification (accepts a model ID or an inference profile ID)
.\deploy.ps1 -Environment prod -EnableBedrock -BedrockModelId us.amazon.nova-micro-v1:0

# Raise the monthly budget alert from the default $5
.\deploy.ps1 -Environment prod -MonthlyBudgetUsd 10

# Deploy a change to the Cognito user pool (the deploy stops and asks for this when needed)
.\deploy.ps1 -Environment prod -PausePasskey

# Show the parameters a deploy would use, without building or deploying
.\deploy.ps1 -Environment prod -WhatIf

# Show the CloudFormation changes a deploy would make, then discard them
.\deploy.ps1 -Environment prod -Preview

# Optional: validate and lint the template before deploying
sam validate -t template.yaml --lint
```

`deploy.ps1` parameters:

| Parameter | Default | Purpose |
| :--- | :--- | :--- |
| `-Environment` | `prod` | Stage name (`[a-z0-9-]`, 1-21 chars). Selects the saved settings and names the database, archive bucket, user pool and log group. |
| `-StackName` | Saved value, else `folio-<Environment>` | CloudFormation stack name. |
| `-Region` | Saved value, else `ca-central-1` | AWS region. |
| `-OwnerEmail` | | Invite this email to the Cognito pool (idempotent). The first one given is saved as the household owner (`OwnerEmail`), who always signs in as an owner. Not valid with Cognito disabled. |
| `-PasskeyRelyingPartyId` | `AppUrl` host | Optional WebAuthn Relying Party ID (hostname) for Cognito passkeys, e.g. `folio.example.com` when using a custom domain. Defaults to the CloudFront `AppUrl` hostname. |
| `-PausePasskey` | off | Pause passkey sign-in during the stack update and restore it afterwards. Required when the deploy changes the user pool; the deploy stops early and says so otherwise. |
| `-DisableCognito` | Off | Single Master Passphrase mode. Needs `-MasterPassword` (or a saved hash). `-DisableCognito:$false` re-enables Cognito. |
| `-MasterPassword` | | Hashed locally with bcrypt; only the hash is sent (`MasterPasswordHash`). |
| `-EnableBedrock` | Off | Tier 4 Bedrock classification. `-EnableBedrock:$false` turns it off. |
| `-BedrockModelId` | `amazon.nova-micro-v1:0` | Model ID or inference profile ID. IAM access is granted to this ID only. |
| `-EnableReceiptReading` | On | Read receipt photos and scanned PDFs with Amazon Textract so they can be searched. `-EnableReceiptReading:$false` turns it off. |
| `-AlarmEmail` | | Email for alarm (SNS) and budget notifications. Pass `''` to remove. |
| `-MonthlyBudgetUsd` | `5` | Account-wide monthly cost budget in USD. Only created when an alarm email is set. |
| `-ExistingVaultBucket` | | Reuse a retained archive bucket instead of creating one. |
| `-AllowedOrigin` | | Extra origin allowed to call the API cross-origin. Leave empty for the default same-origin deployment. |
| `-ReservedConcurrency` | `0` | Optional Lambda reserved concurrency, as a spend cap only. See below. |
| `-RollbackToVersion` | | Point the `live` alias at an earlier version and exit. See [Rolling Back a Deploy](#rolling-back-a-deploy). |
| `-Preview` | | Build and create a CloudFormation change set with the saved settings, print every resource it would add, modify or remove, flag any replacement or removal of the database, backup vault, user pool, archive bucket, CloudFront distribution, secrets or log group, then delete the change set without deploying. `samconfig.toml` and the stack stay unchanged, but the image is pushed to ECR (and deleted again for an existing stack, so previews don't use up the rollback window). Run it before deploying a template change. |
| `-WhatIf` / `-Confirm` | | Standard PowerShell confirmation. `-WhatIf` only prints the parameters and stops before building; it does not contact CloudFormation. |

`HouseholdTimeZone` is a template parameter with no `deploy.ps1` switch (default `America/Toronto`). Set it with `sam deploy --config-env <Environment> --parameter-overrides HouseholdTimeZone=America/Vancouver`, or add it to the saved parameters in `samconfig.toml`. It becomes `FOLIO_TIMEZONE`. The server runs on UTC, so this setting decides what "today" is, where a month starts and ends, and which year a transaction belongs to when closing a year.

What a deploy does:

1. Checks the SAM CLI, Docker and AWS credentials.
2. Runs `sam build --use-buildkit`.
3. On an existing stack, migrates the database while the current version keeps serving. If this fails, nothing is deployed.
4. Runs `sam deploy` with the saved settings, tagging the stack `app=folio` and `env=<Environment>`. A first deploy migrates the new database right after this step.
5. Applies an ECR lifecycle policy to the image repository: untagged images expire after 1 day and only the 5 most recent images are kept.
6. Prints the outputs, including **`AppUrl`**, and invites `-OwnerEmail` if given.

**Open the `AppUrl` output (the CloudFront URL) in your browser.** The `FunctionUrlOrigin` output is the raw Lambda Function URL; it rejects every request that does not carry the CloudFront origin-verify header. The first deploy takes several minutes longer than later ones while CloudFront creates the distribution.

`deploy.ps1` fails fast on authentication, `sam build`, `sam deploy`, or `describe-stacks` errors so a failed container build never provisions orphaned CloudFormation companion stacks. If the deploy fails, `samconfig.toml` is restored to its previous content.

**If the migration fails**, the current version stays live. Fix the reported cause and run the same command again; it continues where it stopped (see [Database Migrations & Maintenance](#database-migrations--maintenance)). If `sam deploy` fails after the migration, the current version keeps running on the newer schema and the next deploy has nothing left to migrate. `-Preview` and `-WhatIf` never migrate.

**Upgrading from an old release**: revisions `0002` and `0003` drop columns that the releases before them still use. If the database is at `0001` or `0002`, the old version shows errors from the migration until the deploy finishes, so upgrade when nobody is using the app and rerun the command if the deploy fails. From `0003` on, the running version keeps working throughout.

**Reserved concurrency** is not needed for safety. Several Lambda instances can serve the app at once because they share one database and a save that loses a race is retried (see [Serverless Architecture Highlights](#serverless-architecture-highlights)). `-ReservedConcurrency` is only an optional spend cap, and a low cap has a cost: when all reserved instances are busy, the Function URL answers `429` instead of queueing the request. Accounts whose Lambda concurrency quota is 10 (new or sandbox accounts) cannot reserve any concurrency, so leave it at `0` there.

**Upgrading a stack deployed before CloudFront was added**: the old `FolioAppUrl` output is gone; use `AppUrl`. The `SessionSecretKey` and `OriginVerifySecret` parameters were removed and `deploy.ps1` drops them from saved settings. Because the session key moves to a new generated secret, existing sessions end once after that upgrade. Later deploys keep the same key, so redeploying no longer signs anyone out.

### Saved Settings (samconfig.toml)

Settings persist per environment in `samconfig.toml` under `[<Environment>.deploy.parameters]`, and the deploy runs with `sam deploy --config-env <Environment>`. A later deploy of the same environment only needs the parameters that change: anything not passed keeps its saved value, so a redeploy does not reset Cognito, Bedrock, alarm or budget settings. Pass a parameter explicitly to change or clear it (for example `-AlarmEmail ''` or `-EnableBedrock:$false`).

`samconfig.toml` holds the `MasterPasswordHash` (when set) and the alarm email. It is git-ignored, and `deploy.ps1` warns if git does not ignore it.

### First-Time Sign-In & Managing Users (Invite-Only Cognito)

When deploying with `-OwnerEmail you@example.com`, Cognito emails an invitation with a temporary password (`no-reply@verificationemail.com`). Open the `AppUrl` and, on your first sign-in:

1. Enter your invited **Email address** and the emailed temporary password.
2. Choose a permanent passphrase (**20+ characters**, at least one lowercase letter).
3. Scan the rendered **TOTP QR code** (or copy the manual setup key) into your authenticator app and enter the 6-digit verification code to issue `HttpOnly` session and refresh cookies.

Once signed in, open **Your profile** (sidebar footer or mobile menu) → **Passkeys** → **Add a passkey** to enroll Face ID, Touch ID, Windows Hello, or a hardware/password-manager passkey. Every household role (including **View only**) can register and remove their own passkeys. Next time you open Folio in that browser, it shows your email and one button, **Continue with a passkey**: nothing to type and no TOTP prompt. **Use your password** and **Use another account** open the full form. In a browser where you last signed in with your passphrase, or never have, enter your email and select **Use a passkey**; it is one tap from then on. The browser remembers only your email and that you used a passkey. Your passphrase and authenticator app stay active as a backup. CloudFormation cannot hold the passkey-as-MFA setting, so a deploy that changes the user pool needs `-PausePasskey`: it pauses passkey sign-in for the few minutes of the update and turns it back on afterwards (also after a failed deploy); passphrase and authenticator sign-in keep working. Without it, `deploy.ps1` checks the template and stops, before changing anything, when the user pool would change.

The first `-OwnerEmail` is saved as the household owner. Without one, the first person to sign in becomes the owner.

To invite more people, open **Household** and use **Add someone**: their name, relationship, **Can sign in**, their email and what they can do (Owner, Can edit, View only), all in one step. They receive the same invitation email, with their name already in their profile. A member added without a sign-in can be invited later from their row. An invitation that was missed or expired can be sent again from **Sign-ins** (the circular arrow). Anyone who signs in without a saved invitation (for example, created directly in the user pool) joins as **View only** until an owner changes their role under **Sign-ins**.

Re-running `deploy.ps1 -OwnerEmail member@example.com` still invites someone (as **View only**, until an owner changes their role), and the AWS CLI works too:

```powershell
aws cognito-idp admin-create-user --user-pool-id <CognitoUserPoolId> --username you@example.com --message-action RESEND --desired-delivery-mediums EMAIL --region ca-central-1
```

You can sign out and lock the session at any time using the **Sign out** button in the desktop sidebar footer or mobile menu. Signing out, or a session expiring, clears your data and personal choices (avatar, hidden accounts, table columns, About you) from the browser; they return from your profile when you sign in again. If signing out can't be completed, Folio says so, keeps you signed in and offers to try again. The theme and the remembered email stay on the device.

### Serverless Architecture Highlights

1. **CloudFront in front of Lambda**: The distribution serves everything from one origin. `/assets/*` (content-hashed Vite files) is cached at the edge with the managed `CachingOptimized` policy; `/api/*` and the app shell are effectively uncached and forward cookies, query strings and the viewer address. CloudFront adds the `X-Folio-Origin-Verify` header on the way to the Function URL. The distribution uses the default `*.cloudfront.net` certificate; a custom domain needs an alternate domain name and a `us-east-1` ACM certificate added to the distribution, which the template does not do.
2. **Lambda Web Adapter**: Runs the standard FastAPI app and compiled React 19 PWA inside AWS Lambda without code changes. Its readiness check calls `/api/health`, which runs a database query. Nothing keeps the function warm, so the first request after a quiet spell waits a few seconds while it starts. The web app is built for that: a browser that was signed in last time draws the app at once and fills it in when the server answers (a remembered flag in local storage, nothing secret; the server still decides). Otherwise it shows the Folio mark, adding "Folio is waking up…" after a moment. The session check and other reads that fail while the server starts (a dropped connection, `502`, `503`, `504`) are retried, and a failed check is never treated as being signed out; after 30 seconds without an answer the app says Folio isn't responding and offers to try again. Once the app is open, a small notice covers any request that takes longer than 1.5 seconds: "Folio is waking up…" if the server hadn't answered for 10 minutes, otherwise "Still working…". Coming back to Folio after such a quiet spell sends one `/api/health` request, so the server is often awake before the first click.
3. **Versioned deploys**: Every deploy publishes a new Lambda version and moves the `live` alias, which the Function URL serves. This is what makes [rollback](#rolling-back-a-deploy) a single alias update.
4. **Invite-Only AWS Cognito + Built-in Sign-In, Passkeys & MFA**: Provisioned with `AllowAdminCreateUserOnly: true`, case-insensitive email usernames, 20-char passphrases, mandatory TOTP MFA (`SOFTWARE_TOKEN_MFA`), native WebAuthn passkeys (`MULTI_FACTOR_WITH_USER_VERIFICATION` configured by `deploy.ps1` against the CloudFront `AppUrl` hostname or `-PasskeyRelyingPartyId`), the Plus tier with threat protection, and deletion protection. The pool is retained when the stack is deleted. The web app handles email/password login, single-step passkey sign-in and management, first-login passphrase replacement, inline SVG QR TOTP enrollment, `HttpOnly` session + refresh cookies, and sidebar/mobile sign-out; pass `-DisableCognito -MasterPassword` to use single Master Passphrase mode instead.
5. **Generated secrets**: `FolioSessionSecret` (session signing key) and `FolioOriginSecret` (origin-verify value) are generated once by CloudFormation in Secrets Manager and stay the same across deploys.
6. **Aurora DSQL database**:
   - The household's data lives in an Aurora DSQL cluster: serverless, PostgreSQL 16 compatible, billed per request, with nothing running while nobody uses the app. The function reaches its public endpoint over TLS without a VPC (and without a NAT gateway), authenticating with an IAM token instead of a password. Every Lambda instance works on the same live data; there is no copy to restore at startup or upload after a change.
   - **Concurrent saves**: transactions run at `REPEATABLE READ` with optimistic concurrency. When two people change the same rows at the same moment, one commit wins and the other is rolled back. The server then runs the losing request again on the current data, after a short randomized pause, up to three attempts in all, so both changes land. Only when every attempt loses does the request return `409` with code `write_conflict`; the web app reloads its data and asks the person to try again. Requests with effects outside the database (sending an invitation, uploading a year archive) are never repeated. To make the replay possible, the request body is held in memory. The OAuth endpoints (`/oauth/*`) are outside this replay: revoking a token and registering a client retry on their own and answer `503` if every attempt loses, and of two simultaneous uses of one code or refresh token only the first succeeds. Local Postgres uses the same isolation level, so development and tests behave the same way.
   - **Bounded transactions**: the database refuses a transaction that changes more than 3,000 rows. Imports commit every 1,000 rows; applying rules, auto-classification, transfer pairing, deleting an account and the demo reset commit every 2,000. If a large import fails part-way, the message says how many rows were saved, and importing the file again adds the rest (rows already saved are skipped).
   - **Schema**: changed only by the deploy step, as the database admin (see [Database Migrations & Maintenance](#database-migrations--maintenance)). Default categories and rules use deterministic UUIDv5 IDs, so seeding twice never duplicates them.
   - **Retention**: the cluster has deletion protection on, `DeletionPolicy: Retain` and `UpdateReplacePolicy: Retain`. AWS Backup takes a daily backup kept for 14 days (`-EnableBackups`, on by default), paired with AWS Backup Audit Manager (daily compliance reports to `backup-audit-reports/` with 30-day S3 expiry) and once-weekly automated Aurora DSQL restore validation (schema, row invariants, read-only `folio_reader` live-count comparison, S3 receipt `HeadObject` spot-checks, and automatic temporary cluster cleanup).
   - The bucket (`folio-vault-${EnvironmentName}-${AWS::AccountId}-${AWS::Region}`), called the archive bucket here and in the scripts, is also retained. It holds closed-year archives (`archives/`, Glacier Instant Retrieval) and receipts (`receipts/`, Standard storage). Current receipts never expire or change storage class; the old version of a deleted receipt is removed after 30 days. Reattach the bucket with `-ExistingVaultBucket`. A reused bucket is not managed by the stack, so it gets none of these lifecycle rules: deleted receipts stay in it as old versions until you add a rule that expires noncurrent versions under `receipts/` (30 days matches Folio's own). Objects left in `database/` and `backups/` by releases that kept the vault in S3 expire after 30 and 7 days.
7. **Optional AWS Bedrock Recourse**: When `EnableBedrock` is `true`, the Lambda role may call `bedrock:InvokeModel` for the configured `BedrockModelId` only (as a foundation model, or as an inference profile in the stack's region together with the foundation models that profile routes to). With Bedrock off, the role has no Bedrock permissions.

### Observability & Alarms

- **Logs**: The app writes one JSON object per line. Lambda sends application and platform logs to the stack-owned log group `/folio/<env>/app` (output `AppLogGroup`), kept for 90 days.
- **Request IDs**: Every response carries an `x-request-id` header. Behind the Lambda Web Adapter it is the request ID from the invocation's request context, and every log line for that request carries the same `request_id`, so a user-reported ID leads straight to the logs.
- **Tracing**: AWS X-Ray active tracing is on for the function.
- **Alarms**: Metric filters turn log events into metrics in the `Folio/<env>` namespace. All alarms are created on every deploy (the backup one only with backups on); they only send notifications when `-AlarmEmail` is set.

  | Alarm | Fires when |
  | :--- | :--- |
  | `http_5xx` | 5 or more server errors in 5 minutes. |
  | `write_conflict` | 5 or more saves in an hour lost every retry to concurrent writers (people were asked to try again). |
  | Database DPUs | The database used more than `-DailyDpuAlarmThreshold` DPUs (default 3,000, about the daily share of the 100,000-DPU monthly free tier) in a day. |
  | Lambda `Errors` | Any invocation error (crash, timeout, failed init) in 5 minutes. |
  | Lambda `Throttles` | Any throttled request in 5 minutes (concurrency limit reached). |
  | Backup jobs | A database backup failed, or expired without starting, in the last day (only with backups on). |

- **Email notifications**: `-AlarmEmail` subscribes the address to an SNS topic. AWS sends an "AWS Notification - Subscription Confirmation" email after the first deploy, and no alarm emails are delivered until you confirm it.
- **Budget**: With `-AlarmEmail` set, an AWS Budget of `-MonthlyBudgetUsd` (default `$5`) emails you when actual spend passes 80% and when forecast spend passes 100%. The budget is account-wide, not limited to Folio's resources. Budget alerts are emailed directly and need no confirmation.

### Costs

For a single household the deployment typically costs a few dollars a month:

- **Baseline, roughly $0-3/month**: Lambda usage for a household fits within or close to the free tier, CloudFront stays within its always-free allowance, and the 6 alarms (7 alarm metrics, the backup one watching two) fit within CloudWatch's 10 free alarm metrics unless your account already uses them (each extra alarm is about $0.10/month).
- **Aurora DSQL**: billed per request in DPUs and per GB-month of storage, with nothing charged while idle. The free tier covers 100,000 DPUs and 1 GB of storage each month, which a household normally stays well inside (50,000 transactions take a few tens of MB). Past it, DPUs cost about $8 per million and storage about $0.33/GB-month (us-east-1 prices; check the ca-central-1 rates). The DPU alarm warns before a month's usage would leave the free tier.
- **AWS Backup**: daily backups kept 14 days, billed per GB-month of backup storage: cents for a household. Turn off with `-EnableBackups:$false`.
- **Secrets Manager, about $0.80/month**: two secrets at about $0.40 each.
- **Closed-year archives**: stored in S3 Glacier Instant Retrieval (about a sixth of the Standard storage price, with a 90-day minimum and 128 KB minimum billable size per object). A year of household transactions is typically well under 1 MB compressed, so archives cost cents per year.
- **Receipts**: S3 Standard storage, a few cents per GB-month. A few hundred photos is well under 1 GB. Reading photos costs a fraction of a cent per page (see [Textract pricing](https://aws.amazon.com/textract/pricing/), Detect Document Text).
- **Cognito Plus**: billed per monthly active user, roughly $0.02 per MAU at the time of writing. Cognito's free tier applies to the Lite and Essentials tiers, not Plus, so check current Cognito pricing. A `-DisableCognito` deployment has no Cognito cost.
- **Bounded storage**: The ECR lifecycle policy keeps at most 5 images, and logs are kept for 90 days.

### Tearing Down

```powershell
# Interactive: prompts for each retained resource
.\teardown.ps1 -Region ca-central-1 -StackName Folio-QA

# One prompt for everything (the database and archive buckets still require typing their id or name)
.\teardown.ps1 -Region ca-central-1 -StackName Folio-QA -DeleteAll

# No prompts: delete the stack and all stack-associated retained resources
.\teardown.ps1 -Region ca-central-1 -StackName Folio-QA -Force
```

`teardown.ps1` deletes the stack (waiting for the CloudFront distribution to be removed, which can take several minutes) and then offers to delete what the stack leaves behind: the database and its backup vault, the archive bucket, the Cognito user pool, the stack's secrets, the SAM ECR companion stack and images, and legacy log groups. Parameters: `-Region`, `-StackName` (default `folio-prod`), `-Environment`, `-Profile`, `-DeleteAll`, `-Force`, `-SkipVaultBackup`.

- **Database export first**: The app is blocked first (function concurrency 0), so nothing is saved that the export misses, and unblocked again if the stack is not deleted after all. Before the database is deleted, every table is exported with `python -m app.cli export` to `folio-db-backup-<cluster>-<yyyyMMdd-HHmmss>.db.zst` in the `Folio-backups` folder in your home directory, created if missing (uv is required). If the export fails, the database is kept, even with `-Force`. The backup vault and its recovery points are deleted only together with the database.
- **Archive and receipt backup first**: Before an archive bucket is emptied, closed-year archives (`archives/`) are downloaded to `folio-vault-backup-<bucket>-<yyyyMMdd-HHmmss>-archives\` and receipts (`receipts/`) to `folio-vault-backup-<bucket>-<yyyyMMdd-HHmmss>-receipts\` in the same folder (the database export does not contain the receipt files), and a `database/folio.db.zst` left by a release that kept the vault in S3 is downloaded beside it. If a download fails, the bucket is kept, even with `-Force`. Pass `-SkipVaultBackup` to skip the exports and downloads on purpose.
- **Typed confirmation**: Deleting the database requires typing its cluster id, and deleting an archive bucket its exact name, including with `-DeleteAll`. Only `-Force` skips this. A database matched only by its `Name` tag, not by the stack, is never deleted by `-DeleteAll` or `-Force`.
- **Reused buckets are protected**: A bucket attached through `ExistingVaultBucketName` predates the stack and is never selected by `-DeleteAll` or `-Force`; it can only be deleted interactively.
- **Cognito user pool**: The stack retains the pool with deletion protection on. When you choose to delete it (or use `-DeleteAll` / `-Force`), the script turns deletion protection off and deletes the pool with all of its users. Users must then be re-invited and re-enrol MFA. A pool matched only by name, not by the stack, is never deleted by `-DeleteAll` or `-Force`.
- **Secrets**: CloudFormation may leave the stack's secrets scheduled for deletion with a recovery window. When chosen, they are force-deleted without recovery. The secrets are unnamed, so a redeploy never collides with them either way.
- The shared SAM CLI deployment bucket (`aws-sam-cli-managed-default-samclisourcebucket-*`) is left untouched.

---

## Backups & Restore

**What exists**:

- **AWS Backup** (AWS only): a daily backup of the database, kept 14 days, in the `folio-<env>-<region>` backup vault.
- **AWS Backup Audit Manager & Weekly Restore Validation** (enabled by default with `-EnableBackups`):
  - **Audit Manager framework** (5 controls: backup plan coverage, 24h frequency / 14d retention, recovery-point minimum retention, encryption, and 24h freshness; `BACKUP_RECOVERY_POINT_MANUAL_DELETION_DISABLED` is intentionally omitted so `teardown.ps1` works cleanly). Daily `CONTROL_COMPLIANCE_REPORT` files (CSV + JSON) are delivered to `s3://<vault>/backup-audit-reports/` and expire after **30 days**. Non-compliant AWS Config events alert `FolioAlarmTopic`.
  - **Weekly DSQL restore validation** (`EventBridge Scheduler` Sundays 08:00 UTC → `Step Functions` → `FolioRestoreValidatorFunction`): restores the newest `COMPLETED` DSQL recovery point into a temporary cluster tagged `purpose=restore-test`, checks `alembic_version`, core table counts, zero orphaned `transaction_splits`, compares counts against the live cluster via read-only `folio_reader` (`dsql:DbConnect`), spot-checks up to 5 S3 receipts via `HeadObject`, publishes metrics (`RestoreTestSuccess`, `RestoreTestDurationSeconds`, `RestoreTestRowCount`, `RestoreTestReceiptsChecked`) to `Folio/<env>`, and unconditionally deletes the temporary cluster on both success and failure paths. Wired to two CloudWatch alarms: failure (`RestoreTestFailureAlarm`) and a 7-day dead-man's switch (`RestoreTestStaleAlarm`).
  - **Estimated cost (`ca-central-1`, once-weekly):** ~$0.45–$1.05/month on top of the baseline (S3 receipts are not backed up via AWS Backup; native S3 Restore Testing would add ~$7.15/month at `$1.65/evaluation`).
- **Exports**: `python -m app.cli export <file>.zip` writes the database (`folio-backup.db.zst`, a compressed SQLite file that opens in any SQLite tool after decompressing it), every receipt file and `checksums.txt`. `--no-receipts` leaves the receipt files out, and a path ending in `.db.zst` writes the database alone, as `teardown.ps1` does before deleting the database. Run an export yourself before a risky change.
- **Download backup** (your profile > Backup, owners only): the same `.zip`, receipt files included, from the browser, without a command line. A receipt that can't be fetched is named on screen and in `missing.txt`, and the rest are still saved. It is refused while any account isn't visible to you. When people sign in with their own accounts, it leaves out what is private to the others: their contribution room, their preferences (such as birth year and postal code) and statement files they uploaded that belong to no account. Use the command line for a complete copy.
- **Receipt files** are not in the database, so AWS Backup doesn't contain them, and neither does a `.db.zst` export. Use a `.zip` backup. On AWS the bucket also keeps a deleted receipt as an old version for 30 days.
- **Closed-year archives**: one read-only `folio-<year>-<timestamp>.db.zst` per closing, in `archives/<year>/` in the archive bucket (Glacier Instant Retrieval, never expired) or `backend/data/archives/<year>/` on Docker and local installs. Each closing records the file's SHA-256, which the download returns in the `X-Archive-SHA256` header. These are a record of the year as closed, not a way to roll the database back.

**Export and import** (any install; on AWS, set `DSQL_ENDPOINT` and use credentials allowed `dsql:DbConnectAdmin`):

Exports are unencrypted copies of your financial data, so keep them outside the repository folder.

```powershell
cd backend
New-Item -ItemType Directory -Force "$HOME\Folio-backups" | Out-Null
uv run python -m app.cli export "$HOME\Folio-backups\folio-backup.zip"   # local Postgres (DATABASE_URL)

$env:DSQL_ENDPOINT = "<DatabaseEndpoint output>"
$env:S3_BUCKET_NAME = "<S3VaultBucket output>"   # for the receipt files
uv run python -m app.cli export "$HOME\Folio-backups\folio-backup.zip"   # the AWS database, as its admin role

Expand-Archive "$HOME\Folio-backups\folio-backup.zip" "$HOME\Folio-backups\folio-backup"
uv run python scripts/vault_zstd.py decompress "$HOME\Folio-backups\folio-backup\folio-backup.db.zst" "$HOME\Folio-backups\folio-backup.db"   # open in a SQLite tool
```

**Receipt files**: `import` puts the files in a `.zip` back and checks each one. A missing or damaged file is listed and the rest are restored; a damaged database part stops the import before anything is written. An import can't be repeated on a database that already has data, so to add files later copy them from the `.zip`'s `receipts/` folder into the receipts folder (or bucket), keeping their `<household>/<year>/<id>` layout. A folder made with `export --receipts <folder>` still works with `import --receipts <folder>`.

On AWS, exporting or importing receipt files needs `S3_BUCKET_NAME` as well as `DSQL_ENDPOINT`, with credentials allowed to read and write `receipts/*`.

`python -m app.cli import <file>.zip` (or a `.db.zst`) loads an export into a freshly migrated database (it replaces the default categories and rules, and refuses a database that already has transactions or other rows). Import before anyone signs in. Use it to restore after a teardown, or to move a household between Docker and AWS.

**Restore from AWS Backup**: AWS Backup restores a recovery point into a **new** cluster (console: AWS Backup > Backup vaults > `folio-<env>-<region>` > the recovery point > Restore). Then either point the app at it, or export from the new cluster and import into the stack's own database:

1. Export from the restored cluster (create the `Folio-backups` folder first, as above): `$env:DSQL_ENDPOINT = "<restored cluster endpoint>"; uv run python -m app.cli export "$HOME\Folio-backups\restore.db.zst"`.
2. Empty the stack's database and import. One way is to delete the stack's cluster (`teardown.ps1`, which exports it first), deploy again (a new, empty, migrated database), then run `import` against the new `DatabaseEndpoint` before anyone signs in.

Expect any edit made between the recovery point and now to be lost.

**Restore on Docker**: `-Clean` also deletes receipt files and closed-year archives, so first copy `backend/data/receipts` and `backend/data/archives` somewhere safe and put them back afterwards (or export to a `.zip`, which carries the receipts). Stop the app, wipe the database (`.\dev.ps1 -Clean`, or drop and recreate the `public` schema), start the app once so it migrates, stop it, then `uv run python -m app.cli import <file>.zip`.

---

## Rolling Back a Deploy

```powershell
.\deploy.ps1 -Environment prod -RollbackToVersion <n>
```

The script lists the function's published versions (marking the one `live` serves), points the `live` alias at version `<n>`, and exits without building or deploying. It prints the command to undo the rollback. The next normal deploy publishes a new version and moves `live` forward again.

- A Lambda version captures its environment variables and settings as well as its image, so rolling back restores that version's configuration too.
- ECR keeps the 5 most recent images, so rollback reaches back about 5 deploys. A version whose image has expired cannot be served.
- **Database migrations are forward-only.** Rolling code back past a migration leaves an older build facing a newer schema. The app logs a warning and serves the database anyway when it sees a revision it does not know, which works when the migration only added columns or tables. If it does not, restore from AWS Backup (see [Backups & Restore](#backups--restore)); edits made since that backup are lost.
- **Use `-RollbackToVersion`, not an older checkout.** Deploying a checkout that lacks the database's latest revision stops at the migration step, before anything is deployed.

### A stack stuck in `UPDATE_ROLLBACK_FAILED`

If a deploy that changed the user pool ran while passkeys were on (an older `deploy.ps1`, or the check bypassed), Cognito refuses both the update and its rollback. The app keeps serving the previous version. Finish the rollback without touching the pool, then deploy again with `-PausePasskey`:

```powershell
aws cloudformation continue-update-rollback --stack-name <stack> --region <region> --resources-to-skip FolioUserPool
aws cloudformation wait stack-rollback-complete --stack-name <stack> --region <region>
.\deploy.ps1 -Environment <env> -PausePasskey
```

---

## AI Assistant Integration (MCP)

Folio includes a built-in **Model Context Protocol (MCP)** server (enabled by default) over **Streamable HTTP** (`/mcp`, stateless JSON responses) so **ChatGPT**, **Claude** (web, Desktop, and Claude Code), and **Antigravity (`agy`) / Gemini** can read and manage your household vault.

### Enabling / Disabling MCP

- **Local / Docker**: enabled by default at `http://localhost:8000/mcp`. Set `FOLIO_MCP_ENABLED=false` in `backend/.env` (or your container environment) and restart Folio to disable it.
- **AWS SAM**: enabled by default at `https://<AppUrl>/mcp` (optionally pass `-McpPublicUrl https://folio.example.com` when using a custom domain). Pass `-EnableMcp:$false` to disable it:

  ```powershell
  .\deploy.ps1 -Environment prod -EnableMcp:$false
  ```

  When `FOLIO_MCP_ENABLED` is `false`, `/mcp`, `/oauth/*`, and `/.well-known/oauth-*` are not served.

### Connecting Clients

Open **Your profile → AI & MCP** in Folio for copy-ready setup commands tailored to your deployment URL.

1. **Claude Code** — *OAuth 2.1 (recommended)*:

   ```bash
   claude mcp add --transport http folio https://<AppUrl>/mcp
   ```

   Run `/mcp` inside Claude Code to sign in with Folio and approve access. Access is read-only unless you say otherwise, so tick **Create, edit and delete data** on the consent screen if it should also make changes. For a static Personal Access Token instead:

   ```bash
   claude mcp add --transport http folio https://<AppUrl>/mcp --header "Authorization: Bearer folio_pat_YOUR_TOKEN"
   ```

2. **Codex CLI & Codex desktop app** — *OAuth 2.1 (recommended)*:

   ```bash
   codex mcp add folio --url https://<AppUrl>/mcp
   codex mcp login folio
   ```

   Configures `~/.codex/config.toml` for both the CLI and desktop app. For a static Personal Access Token instead, set `FOLIO_MCP_TOKEN` in your environment and run:

   ```bash
   codex mcp add folio --url https://<AppUrl>/mcp --bearer-token-env-var FOLIO_MCP_TOKEN
   ```

3. **Antigravity (`agy`) CLI & desktop app** — *Personal Access Token*:
   - Create a **Personal Access Token (`folio_pat_...`)** with `mcp:read` (and optionally `mcp:write`) in **Your profile → AI & MCP**, then run (or copy the pre-filled command shown under your new token):

     ```bash
     agy mcp add --header "Authorization: Bearer folio_pat_YOUR_TOKEN" folio https://<AppUrl>/mcp
     ```

   - This writes `~/.gemini/config/mcp_config.json` for both the `agy` CLI and the Antigravity desktop app. Flags must appear before the server name (`folio`).

4. **Desktop & web apps**:
   - **Claude (web / Desktop) & ChatGPT** — *OAuth 2.1*: Add a custom remote MCP connector in **Settings → Connectors** with URL `https://<AppUrl>/mcp`. The client discovers `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` (RFC 9728 / RFC 8414), registers automatically via **Dynamic Client Registration (RFC 7591)**, and opens Folio's sign-in (Passkey / TOTP MFA / passphrase) followed by the **Connect AI assistant to Folio** consent screen. The app's name there is whatever the app calls itself, so check the address it sends you back to; permission to change data starts unticked.
   - **Cursor & other JSON clients** — *Personal Access Token*: Add `mcpServers.folio` (with `url` and `headers.Authorization: "Bearer folio_pat_YOUR_TOKEN"`) to `~/.cursor/mcp.json`. For VS Code (`.vscode/mcp.json`), use a top-level `"servers"` object with `"type": "http"`.

### Tools

Tools marked ✎ change data: they need the `mcp:write` scope and an owner or member role. Tools marked ⧉ preview by default and change data only when told to (`confirm=true` or `dry_run=false`); the preview works with read-only access.

- **Overview**: `get_dashboard_summary`, `get_needs_attention`, `analyze_spending` (totals by category, payee, member, account, tag or month over any dates, with a comparison to an earlier period; counts only accounts you can see), `list_household_members`, `list_closed_years`
- **Accounts & loans**: `list_accounts`, `get_account_details`, `upsert_account` ✎, `get_loan_amortization`, `estimate_loan_payment`, `manage_loan_prepayment` ✎ (`action="delete"` ⧉), `manage_loan_term` ✎ (listing terms and drafting a renewal are read-only), `manage_asset_value` ✎ (past values of a home, vehicle or other asset; `action="delete"` ⧉)
- **Transactions**: `search_transactions` (also searches the text of receipts, without returning it), `get_transaction`, `create_transaction` ✎, `update_transaction` ✎ (asks for `confirm=true` before changing the amount, date or account of a reconciled transaction), `delete_transaction` ⧉, `batch_categorize_transactions` ✎, `manage_transfer_link` ✎, `import_transactions` ⧉ (up to 500 rows; skips what is already imported), `list_tags`. The transaction tools understand tags. Receipts can't be read or uploaded over MCP.
- **Categories**: `list_categories`, `create_category` ✎, `update_category` ✎, `delete_category` ⧉, `merge_categories` ⧉
- **Classification**: `list_categorization_rules`, `upsert_categorization_rule` ✎, `delete_categorization_rule` ⧉, `test_classification`, `auto_classify_uncategorized` ⧉
- **Budgets**: `get_budget`, `set_budget_item` ✎, `remove_budget_item` ✎, `copy_budget` ✎, `get_cash_flow_forecast`, `list_bills`, `manage_bill` ✎
- **Goals**: `list_goals`, `upsert_goal` ✎, `delete_goal` ⧉, `get_cra_contribution_limits`, `calculate_emergency_fund`
- **Investments**: `get_investment_portfolio`, `get_investment_performance`, `list_investment_activities`, `record_investment_activity` ✎, `update_investment_activity` ⧉, `delete_investment_activity` ⧉, `upsert_holding` ✎, `delete_holding` ⧉, `refresh_market_quotes` ✎

### Security Model

- **Scoped & Revocable**: Tokens carry `mcp:read` (and optional `mcp:write`), are stored solely as SHA-256 hashes in `mcp_tokens`, support OAuth refresh token rotation with replay family revocation, and can be revoked immediately under **Your profile → AI & MCP**. Pausing or removing someone's sign-in revokes all of theirs.
- **App Registrations**: Apps register themselves, so a registration by itself grants nothing. One that nobody approved is removed after about an hour, and makes room first when the limit on registered apps is reached; an app with working access is never removed. Redirect addresses must be plain `https` (or loopback) URLs: user names, backslashes, spaces and control characters are refused.
- **Privacy & Role Enforcement**: Every MCP call runs through Folio's existing `actor.py`, `visibility.py` (`PRIVATE` / `TOTALS` / `HOUSEHOLD`), and `period_lock.py` rules. `VIEWER` users can only grant or use `mcp:read`, and disabled users are blocked immediately. Tokens created under the master passphrase stop working once individual sign-ins (Cognito) are turned on.
- **No Ambient Cookie Auth**: `/mcp` strictly requires `Authorization: Bearer <token>` and ignores browser session cookies.
- **Browser-Only Admin Operations**: Household member/invite management, passkeys, closed-year close/reopen, vault export/import, destructive maintenance, and account deletion are intentionally excluded from MCP.
- **CORS & Edge Routing**: Permissive credential-free CORS (`Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`) is applied strictly to `/mcp`, `/mcp/*`, `/.well-known/*`, `/oauth/token`, `/oauth/register`, and `/oauth/revoke`. On AWS, CloudFront forwards `X-Forwarded-Host` and MCP protocol headers via `FolioMcpHostHeaderFunction` and `FolioMcpOriginRequestPolicy`. The consent API (`/api/oauth/*`) has its own CloudFront behavior, ahead of `/api/*`, so it sees the same public host as the discovery documents. Because Lambda Function URLs rename origin `WWW-Authenticate` headers to `x-amzn-Remapped-www-authenticate` and CloudFront Functions skip `viewer-response` on `>= 400` origin responses, `FolioMcpHostHeaderFunction` (`viewer-request`) answers unauthenticated `/mcp` and `/mcp/*` requests (missing `Authorization: Bearer ...`, excluding `OPTIONS` preflights) directly at the edge with `401 Unauthorized`, `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource", scope="mcp:read"`, and MCP CORS headers so RFC 9728 OAuth discovery works reliably without requiring a cross-region `us-east-1` Lambda@Edge function.

---

## Configuration Reference

| Environment Variable | SAM Parameter | Default | Description |
| :--- | :--- | :--- | :--- |
| `FOLIO_ENV` | `EnvironmentName` | `development` (`prod` in SAM) | Runtime mode and resource naming (`[a-z0-9-]`). `prod` or `production` enables production mode, which is always on in AWS Lambda regardless of this value: API docs hidden, CORS closed by default, setup and destructive maintenance endpoints disabled, generated session key refused |
| `FOLIO_DEFAULT_CURRENCY` | — | `CAD` | Default currency for new accounts and transactions |
| `FOLIO_TIMEZONE` | `HouseholdTimeZone` | `America/Toronto` | The household's time zone (IANA name). Today's date, month boundaries, budgets, forecasts and closed years follow it, not the server's clock |
| — | `EnableCognito` (`-DisableCognito`) | `true` | Provision invite-only AWS Cognito User Pool (Plus tier, threat protection) + TOTP MFA (`false` for Master Passphrase mode) |
| `FOLIO_SECRET_KEY` | — | Random, generated once into `data/.folio_secret_key` | HS256 session signing key for Docker / local installs. Required in production mode when local sign-in is used. Ignored when `FOLIO_SESSION_SECRET_ARN` is set |
| `FOLIO_SESSION_SECRET_ARN` | Set by the template (`FolioSessionSecret`) | `""` | Secrets Manager ARN of the session signing key, read at startup |
| `FOLIO_MASTER_PASSWORD_HASH` | `MasterPasswordHash` (`-MasterPassword`) | `""`, or the hash saved by `/api/auth/setup` | Bcrypt hash of the master passphrase (hashed locally before deploy; `NoEcho` parameter) |
| `FOLIO_ORIGIN_VERIFY_SECRET` | — | `""` | Expected `X-Folio-Origin-Verify` value for Docker behind your own proxy; when set, requests without it get `403`. Ignored when `FOLIO_ORIGIN_SECRET_ARN` is set |
| `FOLIO_ORIGIN_SECRET_ARN` | Set by the template (`FolioOriginSecret`) | `""` | Secrets Manager ARN of the origin-verify value that CloudFront sends |
| `FOLIO_BEDROCK_ENABLED` | `EnableBedrock` (`-EnableBedrock`) | `false` | Enable Tier 4 AWS Bedrock AI auto-classification |
| `FOLIO_BEDROCK_MODEL_ID` | `BedrockModelId` | `amazon.nova-micro-v1:0` | Bedrock model ID or inference profile ID (e.g. `us.amazon.nova-micro-v1:0`) |
| `FOLIO_RECEIPT_READING` | `EnableReceiptReading` (`-EnableReceiptReading`) | `false` (template sets `true`) | Read receipt photos and scanned PDFs with Amazon Textract. PDFs that contain text are read either way |
| `FOLIO_RECEIPT_READING_REGION` | — | `AWS_REGION`, else `AWS_DEFAULT_REGION`, else `ca-central-1` | AWS region receipts are sent to |
| `FOLIO_MCP_ENABLED` | `EnableMcp` (`-EnableMcp:$false` to disable) | `true` | Enable the remote Streamable HTTP MCP server (`/mcp`) and built-in OAuth 2.1 authorization server |
| `FOLIO_PUBLIC_URL` | `McpPublicUrl` (`-McpPublicUrl`) | `""` | Optional canonical `https://` origin (no trailing slash) for OAuth 2.1 discovery documents |
| `FOLIO_BEDROCK_REGION` | — | `AWS_DEFAULT_REGION`, else `ca-central-1` | AWS region for Bedrock Converse API calls |
| `FOLIO_CLASSIFICATION_THRESHOLD`| — | `0.75` | Minimum confidence score for automatic category assignment |
| `FOLIO_MAX_UPLOAD_MB` | — (template sets `4`) | `25` | Maximum size in MB of an uploaded statement or receipt, shown in the upload screen |
| `DATABASE_URL` | — | `postgresql+psycopg://folio:folio@127.0.0.1:5433/folio` | Local and Docker database (PostgreSQL). Ignored when `DSQL_ENDPOINT` is set |
| `DSQL_ENDPOINT` | Set by the template (`FolioDatabase`) | `""` | Aurora DSQL endpoint; the app connects with IAM tokens |
| `DSQL_USER` | Set by the template (`folio_app`) | `folio_app` | Database role the app signs in as on Aurora DSQL |
| — | `EnableBackups` (`-EnableBackups`) | `true` | Daily AWS Backup of the database, kept 14 days |
| — | `DailyDpuAlarmThreshold` | `3000` | Daily database DPU usage that raises the cost alarm |
| `FOLIO_DATA_DIR` | — (template sets `/tmp/folio`) | `backend/data` | Local files: generated session key, master passphrase hash, and closed-year archives and receipts (Docker / local) |
| `FOLIO_TEST_DATABASE_URL` | — | `postgresql+psycopg://folio:folio@127.0.0.1:5433/folio_test` | Database the backend tests use |
| `FOLIO_UPLOAD_DIR` | — (template sets `/tmp/uploads`) | `backend/data/uploads` | Directory for uploaded statements |
| `COGNITO_USER_POOL_ID` | Output from SAM (`-OwnerEmail` invites users) | `""` | AWS Cognito User Pool ID |
| `COGNITO_CLIENT_ID` | Output from SAM | `""` | AWS Cognito App Client ID |
| `COGNITO_REGION` | `AWS::Region` (`-Region`) | `ca-central-1` | AWS region for Cognito IDP / JWKS verification |
| `FOLIO_OWNER_EMAIL` | `OwnerEmail` (first `-OwnerEmail`) | `""` | This email always signs in as a household owner. Empty: the first person to sign in becomes the owner |
| `AWS_REGION` / `AWS_DEFAULT_REGION` | `AWS::Region` (`-Region`) | `ca-central-1` | AWS region for the database, archives and Secrets Manager |
| `S3_BUCKET_NAME` | `ExistingVaultBucketName` (`-ExistingVaultBucket`) | Auto-created (`folio-vault-<env>-<acct>-<region>`) | Private S3 bucket for closed-year archives and receipts (reuse an existing bucket or let SAM create one). Used only on AWS Lambda; ignored by Docker and local installs |
| `FOLIO_CORS_ORIGINS` | `AllowedOrigin` (`-AllowedOrigin`) | `""` | Comma-separated allowed CORS origins. When empty: the localhost dev-server origins in development, and no origins in production mode. The CloudFront deployment is same-origin and needs none |
| — | `ReservedConcurrency` (`-ReservedConcurrency`) | `0` | Optional Lambda reserved concurrency as a spend cap. Requests beyond it get `429`; not needed for data safety |
| — | `AlarmEmail` (`-AlarmEmail`) | `""` | Email for CloudWatch alarm (SNS) and AWS Budgets notifications; confirm the SNS subscription email |
| — | `MonthlyBudgetUsd` (`-MonthlyBudgetUsd`) | `5` | Account-wide monthly cost budget in USD (created only with `AlarmEmail`) |

---

## License

MIT. Copyright (c) 2026 Michael Sanford. See [LICENSE](LICENSE).

The comparison figures (`backend/app/services/comparison/data/statcan.json`) are adapted from Statistics Canada under the [Statistics Canada Open Licence](https://www.statcan.gc.ca/en/terms-conditions/open-licence):

- Adapted from Statistics Canada, [Table 11-10-0016-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=1110001601), Survey of Financial Security, 2023.
- Adapted from Statistics Canada, [Table 36-10-0664-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3610066401), Distributions of household economic accounts, wealth indicators, fourth quarter of 2025.
- Adapted from Statistics Canada, [Table 36-10-0112-01](https://www150.statcan.gc.ca/t1/tbl1/en/tv.action?pid=3610011201), Current and capital accounts, households, third quarter of 2026.

This does not constitute an endorsement by Statistics Canada of this product.
