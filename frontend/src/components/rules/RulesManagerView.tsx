import React, { useState, useEffect, useId, useMemo } from "react";
import { Plus, Pencil, Trash2, RefreshCw, AlertCircle, ChevronRight } from "lucide-react";
import type {
  CategorizationRule,
  Category,
  Account,
  ClassificationResult,
  ClassificationStatus,
  ClassificationTier,
} from "../../types";
import { api, errorMessage } from "../../services/api";
import { accountOptionName, isOpenAccount } from "../../utils/accounts";
import { formatPercent } from "../../utils/format";
import { NumberField } from "../common/NumberField";
import { useIsPhone } from "../../hooks/useMediaQuery";
import {
  checkboxClass,
  chipTab,
  dangerIconButton as deleteButton,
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
  segmentTrack,
} from "../common/ui";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { CategoryChip } from "../common/CategoryChip";
import { Dialog } from "../common/Dialog";
import { setRouteParams, useRoute } from "../../utils/route";
import { CategoriesSection } from "../categories/CategoriesSection";
import { TagsSection } from "../tags/TagsSection";
import { RuleDialog } from "./RuleDialog";
import { RuleSwitch } from "./RuleSwitch";
import { PATTERN_TYPE_LABELS } from "./patternTypes";

/** Rules drawn at a time; "Show more" adds another page. */
const RULES_PAGE_SIZE = 200;

const fieldLabel = "block text-sm text-sub mb-2";

interface RulesManagerViewProps {
  categories: Category[];
  accounts?: Account[];
  /** Closed ones, to name a rule's existing limit. */
  closedAccounts?: Account[];
  onDataModified?: () => void;
}

export const RulesManagerView: React.FC<RulesManagerViewProps> = ({
  categories,
  accounts: propAccounts,
  closedAccounts = [],
  onDataModified,
}) => {
  // The section is in the address, so Back, refresh and bookmarks keep it.
  const { section: routeSection } = useRoute().params;
  const activeTab =
    routeSection === "categories" || routeSection === "tags" || routeSection === "engine" ? routeSection : "rules";
  const openSection = (next: "rules" | "categories" | "tags" | "engine") =>
    setRouteParams({ section: next === "rules" ? undefined : next }, { replace: false });

  // Rules list state
  const [rules, setRules] = useState<CategorizationRule[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const uid = useId();
  const searchId = `${uid}-search`;
  // The rule awaiting "Delete for good", and what went wrong deleting it.
  const [pendingDelete, setPendingDelete] = useState<CategorizationRule | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  // Categories by id, built once rather than searched for every row.
  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  // Only one layout is mounted: a feed on phones, the table from `md` up.
  const isPhone = useIsPhone();
  // The open rule form: `rule` is null for a new one.
  const [editor, setEditor] = useState<{ rule: CategorizationRule | null } | null>(null);
  // Rules whose on/off change is still saving, and the last one that failed.
  const [togglingIds, setTogglingIds] = useState<ReadonlySet<string>>(new Set());
  const [toggleError, setToggleError] = useState<string | null>(null);
  // Phones: a rule row opens this sheet with its details and actions.
  const [sheetRuleId, setSheetRuleId] = useState<string | null>(null);
  const [shownCount, setShownCount] = useState(RULES_PAGE_SIZE);
  const query = search.trim().toLowerCase();
  const filteredRules = useMemo(
    () =>
      query
        ? rules.filter((r) =>
            [r.pattern, r.normalized_payee_override ?? "", categoryById.get(r.category_id)?.name ?? ""].some((t) =>
              t.toLowerCase().includes(query),
            ),
          )
        : rules,
    [rules, query, categoryById],
  );
  const shownRules = useMemo(() => filteredRules.slice(0, shownCount), [filteredRules, shownCount]);
  // Accounts state (from props or loaded dynamically)
  const [accounts, setAccounts] = useState<Account[]>(propAccounts || []);

  // Simple Rule Matcher Sandbox (inside Active Rules tab)
  const [testPayee, setTestPayee] = useState("");
  const [testAmount, setTestAmount] = useState<number | null>(-25.5);
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    suggested_category_id?: string;
    suggested_payee?: string;
  } | null>(null);

  // Classification Engine & Sandbox State
  const [engineStatus, setEngineStatus] = useState<ClassificationStatus | null>(null);
  const [isStatusLoading, setIsStatusLoading] = useState(false);

  // Interactive Classifier Sandbox Form State
  const [sandboxPayee, setSandboxPayee] = useState("TIM HORTONS #4921 TORONTO ON");
  const [sandboxAmount, setSandboxAmount] = useState<number | string>(-4.85);
  const [sandboxAccountId, setSandboxAccountId] = useState<string>("");
  const [sandboxEnableBedrock, setSandboxEnableBedrock] = useState(false);
  const [isClassifying, setIsClassifying] = useState(false);
  const [classificationResult, setClassificationResult] = useState<ClassificationResult | null>(null);
  const [classificationError, setClassificationError] = useState<string | null>(null);

  // Batch Auto-Classify State
  const [minConfidence, setMinConfidence] = useState(0.75);
  const [batchEnableBedrock, setBatchEnableBedrock] = useState(false);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchResultSummary, setBatchResultSummary] = useState<string | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);

  const loadRules = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await api.getRules();
      setRules(data);
    } catch (err) {
      console.error(err);
      setLoadError(errorMessage(err));
    } finally {
      setIsLoading(false);
    }
  };

  /** Reload behind what is on screen, so the list and focus stay put. */
  const refreshRules = () => api.getRules().then(setRules).catch(console.error);

  const loadEngineStatus = async () => {
    setIsStatusLoading(true);
    try {
      const status = await api.classification.getStatus();
      setEngineStatus(status);
      if (status.bedrock_enabled) {
        setSandboxEnableBedrock(true);
        setBatchEnableBedrock(true);
      }
    } catch (err) {
      console.warn("Could not load classification status, using default state", err);
      setEngineStatus({
        bedrock_enabled: false,
        bedrock_model_id: "amazon.nova-micro-v1:0",
        bedrock_region: "ca-central-1",
        confidence_threshold: 0.75,
        rules_count: rules.length,
        historical_matches_available: true,
      });
    } finally {
      setIsStatusLoading(false);
    }
  };

  useEffect(() => {
    const previous = document.title;
    document.title = "Rules · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  useEffect(() => {
    loadRules();
    loadEngineStatus();
    if (!propAccounts || propAccounts.length === 0) {
      api.getAccounts().then(setAccounts).catch(console.error);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- load once on mount; later reloads are explicit
  }, []);

  const ruleSaved = (saved: CategorizationRule) => {
    setRules((list) =>
      list.some((r) => r.id === saved.id) ? list.map((r) => (r.id === saved.id ? saved : r)) : [...list, saved],
    );
    setEditor(null);
    refreshRules();
    loadEngineStatus();
  };

  const toggleRule = async (rule: CategorizationRule) => {
    const setOn = (on: boolean) =>
      setRules((list) => list.map((r) => (r.id === rule.id ? { ...r, is_active: on } : r)));
    const setBusy = (busy: boolean) =>
      setTogglingIds((ids) => {
        const next = new Set(ids);
        if (busy) next.add(rule.id);
        else next.delete(rule.id);
        return next;
      });
    setToggleError(null);
    setBusy(true);
    setOn(!rule.is_active);
    try {
      await api.updateRule(rule.id, { is_active: !rule.is_active });
    } catch (err) {
      setOn(rule.is_active);
      setToggleError(
        `Couldn't turn the rule for ${rule.pattern} ${rule.is_active ? "off" : "on"}. ${errorMessage(err)}`,
      );
    } finally {
      setBusy(false);
    }
  };

  const categoriesChanged = () => {
    onDataModified?.();
    refreshRules();
    loadEngineStatus();
  };

  const everyAccount = [...accounts, ...closedAccounts.filter((c) => !accounts.some((a) => a.id === c.id))];

  const limitText = (rule: CategorizationRule) => {
    if (!rule.target_account_id) return null;
    const account = everyAccount.find((a) => a.id === rule.target_account_id && !a.redacted);
    return account ? `Only for ${accountOptionName(account)}` : "Only for an account you can't see";
  };

  const ruleSwitch = (rule: CategorizationRule) => (
    <RuleSwitch
      on={rule.is_active}
      label={`Use rule ${rule.pattern}`}
      busy={togglingIds.has(rule.id)}
      onToggle={() => toggleRule(rule)}
    />
  );

  const toggleAlert = toggleError && (
    <p role="alert" className="mb-4 text-base text-negative break-words">
      {toggleError}
    </p>
  );

  const askDeleteRule = (rule: CategorizationRule) => {
    setDeleteError(null);
    setPendingDelete(rule);
  };

  const handleDeleteRule = async () => {
    if (!pendingDelete || isDeleting) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteRule(pendingDelete.id);
      setPendingDelete(null);
      loadRules();
      loadEngineStatus();
    } catch (err) {
      setDeleteError(`Couldn't delete the rule. ${errorMessage(err)}`);
    } finally {
      setIsDeleting(false);
    }
  };

  const handleTestMatch = async () => {
    if (!testPayee) return;
    setTestError(null);
    try {
      const res = await api.testRule({
        raw_payee: testPayee,
        amount: testAmount ?? 0,
      });
      setTestResult(res);
    } catch (err) {
      setTestError(`Couldn't test the rule. ${errorMessage(err)}`);
    }
  };

  // Run live classification in Sandbox
  const handleRunLiveClassification = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!sandboxPayee.trim()) return;

    setIsClassifying(true);
    setClassificationError(null);
    try {
      const res = await api.classification.evaluate({
        raw_payee: sandboxPayee.trim(),
        amount: sandboxAmount !== "" ? Number(sandboxAmount) : undefined,
        account_id: sandboxAccountId || undefined,
        enable_bedrock: sandboxEnableBedrock,
      });
      setClassificationResult(res);
    } catch (err) {
      setClassificationError(`Couldn't classify that. ${errorMessage(err)}`);
    } finally {
      setIsClassifying(false);
    }
  };

  // Run batch auto-classification across uncategorized transactions
  const handleRunBatchAutoClassify = async () => {
    setIsBatchRunning(true);
    setBatchResultSummary(null);
    setBatchError(null);
    try {
      const res = await api.classification.autoClassifyUncategorized({
        min_confidence: minConfidence,
        enable_bedrock: batchEnableBedrock,
        dry_run: false,
      });
      const classified = res.classified_count ?? res.updated_count ?? 0;
      const remaining = res.remaining_count ?? 0;
      setBatchResultSummary(`${classified} transactions classified, ${remaining} remaining uncategorized`);
      if (onDataModified) {
        onDataModified();
      }
    } catch (err) {
      setBatchError(`Couldn't classify the transactions. ${errorMessage(err)}`);
    } finally {
      setIsBatchRunning(false);
    }
  };

  const getTierBadge = (tier: ClassificationTier) => {
    const label =
      tier === "EXPLICIT_RULE"
        ? "Rule"
        : tier === "USER_HISTORY"
        ? "User history"
        : tier === "HEURISTIC"
        ? "Heuristics"
        : tier === "BEDROCK_AI"
        ? "AI"
        : "Unclassified";
    return (
      <span className="rounded-md px-1.5 py-0.5 text-sm bg-surface-subtle text-sub">{label}</span>
    );
  };

  const getConfidenceLabel = (confidence: number) => {
    if (confidence >= 0.85) return "High confidence";
    if (confidence >= 0.65) return "Medium confidence";
    return "Low confidence";
  };

  const tierCards: Array<{
    tier: string;
    title: string;
    description: string;
    active: boolean;
    status: string;
  }> = [
    {
      tier: "Tier 1",
      title: "Local rules",
      description: `${engineStatus?.rules_count ?? rules.length} explicit pattern and regex rules, 100% confidence`,
      active: true,
      status: "Active",
    },
    {
      tier: "Tier 2",
      title: "User history",
      description: "Frequency match on previously categorized ledger entries, 85–98% confidence",
      active: true,
      status: "Active",
    },
    {
      tier: "Tier 3",
      title: "Heuristics",
      description: "Bilingual token taxonomy, amount size and cash-flow direction",
      active: true,
      status: "Active",
    },
    {
      tier: "Tier 4",
      title: "AI model",
      description: engineStatus?.bedrock_enabled
        ? "Ambiguous payees are sent to a language model"
        : "No external network calls, runs fully offline",
      active: !!engineStatus?.bedrock_enabled,
      status: engineStatus?.bedrock_enabled ? "Enabled" : "Off",
    },
  ];

  const tabClass = (active: boolean) => `${chipTab(active)} -mb-px`;

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      {/* Header & Tab Switcher */}
      <header className="flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-semibold text-main">Rules and categories</h1>
          <p className="text-sm text-sub mt-1">
            Set categorization rules, manage categories and tags or test the classification engine
          </p>
        </div>

        {/* Tab Switcher */}
        <div role="group" aria-label="Rules view" className={`${segmentTrack} self-start sm:self-auto`}>
          <button
            type="button"
            aria-pressed={activeTab === "rules"}
            onClick={() => openSection("rules")}
            className={tabClass(activeTab === "rules")}
          >
            <span>Active rules</span>
            <span className="tabular-nums font-normal text-sub">{rules.length}</span>
          </button>

          <button
            type="button"
            aria-pressed={activeTab === "categories"}
            onClick={() => openSection("categories")}
            className={tabClass(activeTab === "categories")}
          >
            <span>Categories</span>
            <span className="tabular-nums font-normal text-sub">{categories.length}</span>
          </button>

          <button
            type="button"
            aria-pressed={activeTab === "tags"}
            onClick={() => openSection("tags")}
            className={tabClass(activeTab === "tags")}
          >
            Tags
          </button>

          <button
            type="button"
            aria-pressed={activeTab === "engine"}
            onClick={() => {
              openSection("engine");
              loadEngineStatus();
            }}
            className={tabClass(activeTab === "engine")}
          >
            Classification engine
          </button>
        </div>
      </header>

      {/* ACTIVE RULES */}
      {activeTab === "rules" && (
        <div className={pageStack}>
          {/* Action Row */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1 basis-60 text-base text-sub">
              When statements are imported, your own rules run first, then the built-in ones, each in priority order starting from 1
            </div>
            <button type="button" onClick={() => setEditor({ rule: null })} className={`${primaryButton} shrink-0`}>
              <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> New rule
            </button>
          </div>

          {/* Simple Matcher Sandbox */}
          <section className={section}>
            <div className={sectionHeader}>
              <h2 className={sectionTitle}>Test rules</h2>
              <p className={sectionSub}>
                Enter raw statement text to see which rule matches and what category and payee it assigns
              </p>
            </div>

            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
              <input
                type="text"
                placeholder="Statement text"
                aria-label="Statement text"
                value={testPayee}
                onChange={(e) => setTestPayee(e.target.value)}
                className={`${inputClass} min-w-0 sm:flex-1 sm:w-auto sm:min-w-[220px] font-mono`}
              />
              <div className="flex items-center gap-2">
                <NumberField
                  step="0.01"
                  placeholder="Amount"
                  aria-label="Amount"
                  value={testAmount}
                  onValueChange={setTestAmount}
                  className={`${inputClass} w-28 tabular-nums`}
                />
                <button type="button" onClick={handleTestMatch} className={`${secondaryButton} flex-1 sm:flex-none`}>
                  Test match
                </button>
              </div>
            </div>

            {testError && (
              <p role="alert" className="mt-4 text-base text-negative break-words">
                {testError}
              </p>
            )}

            {testResult && (
              <div className={`mt-6 pt-4 ${hairline} text-base`}>
                {testResult.matched ? (
                  <div className="flex items-start gap-3">
                    <span className="w-2 h-2 rounded-full bg-positive mt-2 shrink-0" />
                    <div className="min-w-0">
                      <div className="font-semibold text-main">Match found</div>
                      <div className="text-sm text-sub mt-1 break-words">
                        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
                          Category{" "}
                          <CategoryChip
                            category={(testResult.suggested_category_id ? categoryById.get(testResult.suggested_category_id) : undefined) ?? null}
                            emptyLabel="Unknown"
                          />
                        </span>{" "}
                        · Payee <span className="text-main">{testResult.suggested_payee || testPayee}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-sub">
                    No rule matched this description and amount. It will fall back to the classification engine.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Rules Container */}
          <section className={section} aria-busy={isLoading}>
            {!isLoading && !loadError && rules.length > 0 && (
              <div className="mb-4">
                <label htmlFor={searchId} className="sr-only">
                  Search rules
                </label>
                <input
                  id={searchId}
                  type="search"
                  placeholder="Search by pattern, payee or category"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setShownCount(RULES_PAGE_SIZE);
                  }}
                  className={`${inputClass} sm:max-w-md`}
                />
              </div>
            )}

            {toggleAlert}

            {isLoading ? (
              <div role="status" className={`px-4 py-12 text-center ${loneText}`}>
                Loading rules…
              </div>
            ) : loadError ? (
              <div role="alert" className="px-4 py-12 text-center space-y-4">
                <p className={`${loneText} break-words`}>Couldn't load your rules. {loadError}</p>
                <button type="button" onClick={loadRules} className={secondaryButton}>
                  Retry
                </button>
              </div>
            ) : rules.length === 0 ? (
              <div className="px-4 py-12 text-center space-y-4">
                <p className={loneText}>No rules yet</p>
                <p className="text-sm text-sub max-w-md mx-auto">
                  A rule files matching statements under a category as they are imported. Make one here, or
                  categorise a transaction in the ledger and choose to remember it.
                </p>
                <button type="button" onClick={() => setEditor({ rule: null })} className={primaryButton}>
                  <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Make your first rule
                </button>
              </div>
            ) : filteredRules.length === 0 ? (
              <div role="status" className="px-4 py-12 text-center space-y-4">
                <p className={`${loneText} break-words`}>No rules match "{search.trim()}".</p>
                <button type="button" onClick={() => setSearch("")} className={secondaryButton}>
                  Clear search
                </button>
              </div>
            ) : isPhone ? (
              /* Phone rules feed (< md): read-only; a tap opens the rule's sheet */
              <div className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
                {shownRules.map((rule) => {
                  const cat = categoryById.get(rule.category_id);
                  return (
                    <button
                      key={rule.id}
                      type="button"
                      onClick={() => setSheetRuleId(rule.id)}
                      aria-label={`Rule ${rule.pattern}${rule.is_active ? "" : ", off"}, details and actions`}
                      className="w-full px-1 py-4 flex items-start gap-3 text-left bg-surface-hover transition-colors cursor-pointer"
                    >
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="tabular-nums text-sm text-sub">#{rule.priority}</span>
                          <span className="rounded-md px-1.5 py-0.5 text-sm bg-surface-subtle text-sub">
                            {PATTERN_TYPE_LABELS[rule.pattern_type] ?? rule.pattern_type}
                          </span>
                          {!rule.is_active && (
                            <span className="rounded-md border border-control px-1.5 text-sm text-main">Off</span>
                          )}
                        </div>
                        <div className={`font-mono text-base break-all ${rule.is_active ? "text-main" : "text-sub"}`}>
                          {rule.pattern}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                          <CategoryChip category={cat ?? null} emptyLabel="Unknown" />
                          {rule.normalized_payee_override && (
                            <span className="text-sub break-words min-w-0">
                              → <span className="text-main">{rule.normalized_payee_override}</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <ChevronRight className="w-5 h-5 mt-0.5 text-sub shrink-0" strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  );
                })
}
              </div>
            ) : (
              /* Rules table (tablet and desktop, >= md) */
              <div className="border-b border-subtle">
                <table className="w-full table-fixed text-left text-sm">
                  <thead className="border-y border-subtle">
                    <tr className="h-10 text-sm text-sub">
                      <th className="px-2 lg:px-3 font-normal w-16 lg:w-20">Priority</th>
                      <th className="hidden xl:table-cell px-3 font-normal w-28">Match type</th>
                      <th className="px-3 font-normal">Pattern</th>
                      <th className="hidden lg:table-cell px-3 font-normal w-[34%] xl:w-[22%]">Category</th>
                      <th className="hidden xl:table-cell px-3 font-normal w-[18%]">Payee override</th>
                      <th className="px-2 font-normal w-20">On</th>
                      <th className="px-2 font-normal w-14 pointer-coarse:w-16 lg:w-24 lg:pointer-coarse:w-28">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {shownRules.map((rule) => {
                      const cat = categoryById.get(rule.category_id);
                      return (
                        <tr key={rule.id} className="h-12 text-main bg-surface-hover transition-colors align-middle">
                          <td className="px-2 lg:px-3 tabular-nums text-sub break-words">#{rule.priority}</td>
                          <td className="hidden xl:table-cell px-3">
                            <span className="rounded-md px-1.5 py-0.5 text-sm bg-surface-subtle text-sub break-words">
                              {PATTERN_TYPE_LABELS[rule.pattern_type] ?? rule.pattern_type}
                            </span>
                          </td>
                          <td className="px-3 py-1 min-w-0">
                            <div className={`font-mono break-words ${rule.is_active ? "text-main" : "text-sub"}`}>
                              {rule.pattern}
                            </div>
                            <div className="xl:hidden text-sm text-sub break-words">
                              {PATTERN_TYPE_LABELS[rule.pattern_type] ?? rule.pattern_type}
                            </div>
                            <div className="lg:hidden py-1">
                              <CategoryChip category={cat ?? null} emptyLabel="Unknown" />
                            </div>
                            {limitText(rule) && (
                              <div className="text-sm text-sub break-words">{limitText(rule)}</div>
                            )}
                            {rule.normalized_payee_override && (
                              <div className="xl:hidden text-sm text-sub break-words">
                                → {rule.normalized_payee_override}
                              </div>
                            )}
                          </td>
                          <td className="hidden lg:table-cell px-3 min-w-0">
                            <CategoryChip category={cat ?? null} emptyLabel="Unknown" />
                          </td>
                          <td className="hidden xl:table-cell px-3 text-sub min-w-0">
                            <div className="break-words">
                              {rule.normalized_payee_override || <span className="text-sub">–</span>}
                            </div>
                          </td>
                          <td className="px-2">{ruleSwitch(rule)}</td>
                          <td className="px-2">
                            <div className="flex flex-wrap justify-end">
                              <button
                                type="button"
                                onClick={() => setEditor({ rule })}
                                aria-label={`Edit rule ${rule.pattern}`}
                                title="Edit rule"
                                className={iconButton}
                              >
                                <Pencil className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => askDeleteRule(rule)}
                                aria-label={`Delete rule ${rule.pattern}`}
                                title="Delete rule"
                                className={deleteButton}
                              >
                                <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
}
                  </tbody>
                </table>
              </div>
            )}
            {!isLoading && filteredRules.length > shownCount && (
              <div className="flex flex-wrap items-center justify-between gap-3 px-1 py-4">
                <p role="status" className="text-sm text-sub">
                  Showing {shownCount} of {filteredRules.length} rules
                </p>
                <button
                  type="button"
                  onClick={() => setShownCount((n) => n + RULES_PAGE_SIZE)}
                  className={secondaryButton}
                >
                  Show more
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {activeTab === "categories" && (
        <CategoriesSection categories={categories} onChanged={categoriesChanged} />
      )}

      {activeTab === "tags" && <TagsSection />}

      {/* CLASSIFICATION ENGINE & SANDBOX */}
      {activeTab === "engine" && (
        <div className={pageStack}>
          {/* Engine Status Banner */}
          <section className={section}>
            <div className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 ${sectionHeader}`}>
              <div className="min-w-0">
                <h2 className={sectionTitle}>Classification tiers</h2>
                <p className={sectionSub}>
                  Each transaction goes through the tiers in order until one is confident enough
                </p>
              </div>
              <button
                type="button"
                onClick={loadEngineStatus}
                disabled={isStatusLoading}
                className={secondaryButton}
                title="Refresh status"
              >
                <RefreshCw
                  className={`w-4 h-4 ${isStatusLoading ? "animate-spin" : ""}`}
                  strokeWidth={1.5}
                />
                <span>Refresh</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-8">
              {tierCards.map((t) => (
                <div key={t.tier} className={`min-w-0 pt-3 ${hairline}`}>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-sub">{t.tier}</span>
                    <span className="inline-flex items-center gap-1.5 text-sub">
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          t.active ? "bg-positive" : "bg-[var(--text-muted)]"
                        }`}
                      />
                      {t.status}
                    </span>
                  </div>
                  <div className="mt-2 text-base font-semibold text-main">{t.title}</div>
                  <div className="mt-1 text-sm text-sub leading-relaxed">{t.description}</div>
                </div>
              ))}
            </div>
          </section>

          {/* Live Interactive Classifier Sandbox */}
          <section className={section}>
            <div className={sectionHeader}>
              <h2 className={sectionTitle}>Classifier sandbox</h2>
              <p className={sectionSub}>
                Enter raw statement text, an amount and an account to see which tier resolves it and how confident it is
              </p>
            </div>

            <form
              onSubmit={handleRunLiveClassification}
              data-testid="live-classifier-form"
              className="space-y-4"
            >
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                {/* Raw Payee Input */}
                <div className="md:col-span-5">
                  <label htmlFor="sandboxPayee" className={fieldLabel}>Statement text</label>
                  <input
                    id="sandboxPayee"
                    type="text"
                    placeholder="TIM HORTONS #4921 TORONTO ON"
                    value={sandboxPayee}
                    onChange={(e) => setSandboxPayee(e.target.value)}
                    className={`${inputClass} font-mono`}
                    required
                  />
                </div>

                {/* Amount Input */}
                <div className="md:col-span-2">
                  <label htmlFor="sandboxAmount" className={fieldLabel}>Amount</label>
                  <input
                    id="sandboxAmount"
                    type="number"
                    step="0.01"
                    placeholder="-4.85"
                    value={sandboxAmount}
                    onChange={(e) => setSandboxAmount(e.target.value)}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>

                {/* Account Selector */}
                <div className="md:col-span-3">
                  <label htmlFor="sandboxAccount" className={fieldLabel}>Account</label>
                  <select
                    id="sandboxAccount"
                    value={sandboxAccountId}
                    onChange={(e) => setSandboxAccountId(e.target.value)}
                    className={inputClass}
                  >
                    <option value="">Any account</option>
                    {accounts.filter(isOpenAccount).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.type})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Submit Action */}
                <div className="md:col-span-2 flex flex-col justify-end">
                  <button
                    type="submit"
                    onClick={handleRunLiveClassification}
                    disabled={isClassifying || !sandboxPayee.trim()}
                    className={`${primaryButton} w-full disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    {isClassifying ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                        <span>Classifying…</span>
                      </>
                    ) : (
                      <span>Classify</span>
                    )}
                  </button>
                </div>
              </div>

              {/* Enable Bedrock Recourse Checkbox */}
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="sandboxEnableBedrock"
                  checked={sandboxEnableBedrock}
                  onChange={(e) => setSandboxEnableBedrock(e.target.checked)}
                  className={checkboxClass}
                />
                <label htmlFor="sandboxEnableBedrock" className="text-base md:text-sm text-sub cursor-pointer select-none">
                  Fall back to AI when local confidence is too low
                </label>
              </div>
            </form>

            {classificationError && (
              <div role="alert" className="mt-4 p-4 rounded-lg bg-negative-subtle text-base text-negative flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="min-w-0 break-words">{classificationError}</span>
              </div>
            )}

            {/* Results Card */}
            {classificationResult && (
              <div className={`mt-8 pt-6 ${hairline} space-y-5 animate-in fade-in`}>
                <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                  <div className="min-w-0">
                    <span className={labelText}>Result</span>
                    <div className="mt-1 flex items-center gap-2 flex-wrap">
                      {(() => {
                        const known = (classificationResult.category_id ? categoryById.get(classificationResult.category_id) : undefined);
                        const name = classificationResult.category_name || known?.name;
                        return (
                          <CategoryChip
                            category={
                              name
                                ? {
                                    name,
                                    color: classificationResult.category_color || known?.color,
                                    icon: known?.icon,
                                  }
                                : null
                            }
                            emptyLabel={classificationResult.matched ? "Matched" : "Uncategorized"}
                          />
                        );
                      })()}
                      {getTierBadge(classificationResult.tier)}
                    </div>
                  </div>

                  {/* Confidence meter */}
                  <div className="w-full sm:w-56 space-y-2">
                    <div className="flex items-center justify-between text-sm">
                      <span className="tabular-nums text-main">
                        {formatPercent(classificationResult.confidence * 100)}
                      </span>
                      <span className="text-sub">
                        {getConfidenceLabel(classificationResult.confidence)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-surface-subtle rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-500 ${
                          classificationResult.confidence >= 0.85
                            ? "bg-positive"
                            : classificationResult.confidence >= 0.65
                            ? "bg-warning"
                            : "bg-[var(--text-muted)]"
                        }`}
                        style={{
                          width: `${Math.min(100, Math.max(0, classificationResult.confidence * 100))}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>

                {/* Details Grid */}
                <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4 text-base md:text-sm">
                  <div className="min-w-0">
                    <dt className={labelText}>Normalized payee</dt>
                    <dd className="mt-1 text-main font-mono break-all">
                      {classificationResult.normalized_payee || sandboxPayee}
                    </dd>
                  </div>

                  <div className="min-w-0">
                    <dt className={labelText}>Category ID</dt>
                    <dd className="mt-1 text-main font-mono break-all">
                      {classificationResult.category_id || "None"}
                    </dd>
                  </div>

                  <div className="min-w-0">
                    <dt className={labelText}>Tier</dt>
                    <dd className="mt-1 text-main font-mono">{classificationResult.tier}</dd>
                  </div>
                </dl>

                {/* Diagnostic Reason */}
                <div className="text-sm">
                  <span className={labelText}>Reason</span>
                  <div className="mt-1 text-sub font-mono text-sm leading-relaxed break-words">
                    {classificationResult.reason || "Engine evaluated successfully"}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Batch Auto-Classify Uncategorized Transactions Card */}
          <section className={section}>
            <div className={sectionHeader}>
              <h2 className={sectionTitle}>Classify uncategorized transactions</h2>
              <p className={sectionSub}>
                Run every ledger transaction without a category through the classification engine
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-6 text-base md:text-sm">
              {/* Confidence Threshold Slider */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="minConfidenceSlider" className="text-main">Minimum confidence</label>
                  <span className="tabular-nums text-main">
                    {formatPercent(minConfidence * 100)}
                  </span>
                </div>
                <input
                  id="minConfidenceSlider"
                  type="range"
                  min="0.50"
                  max="0.95"
                  step="0.05"
                  value={minConfidence}
                  onChange={(e) => setMinConfidence(parseFloat(e.target.value))}
                  className="w-full accent-[var(--accent-primary)] cursor-pointer"
                />
                <p className="text-sm text-sub">
                  Transactions scoring below {formatPercent(minConfidence * 100)} stay uncategorized for manual review
                </p>
              </div>

              {/* Options & Action */}
              <div className="space-y-4 flex flex-col justify-between">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="batchEnableBedrock"
                    checked={batchEnableBedrock}
                    onChange={(e) => setBatchEnableBedrock(e.target.checked)}
                    className={checkboxClass}
                  />
                  <label htmlFor="batchEnableBedrock" className="text-base md:text-sm text-sub cursor-pointer select-none">
                    Use AI for ambiguous payees
                  </label>
                </div>

                <button
                  type="button"
                  onClick={handleRunBatchAutoClassify}
                  disabled={isBatchRunning}
                  className={`${primaryButton} w-full sm:w-auto sm:self-start disabled:opacity-50 disabled:cursor-not-allowed`}
                >
                  {isBatchRunning ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                      <span>Classifying transactions…</span>
                    </>
                  ) : (
                    <span>Run auto-classification</span>
                  )}
                </button>
              </div>
            </div>

            {batchError && (
              <div role="alert" className="mt-4 p-4 rounded-lg bg-negative-subtle text-base text-negative flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
                <span className="min-w-0 break-words">{batchError}</span>
              </div>
            )}

            {batchResultSummary && (
              <div className="mt-6 p-4 rounded-lg bg-positive-subtle text-base flex items-start gap-3 animate-in fade-in">
                <span className="w-2 h-2 rounded-full bg-positive mt-2 shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold text-main">Auto-classification complete</div>
                  <div className="text-sm mt-1 text-sub break-words">{batchResultSummary}</div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Phone: a rule's details and actions */}
      {(() => {
        const rule = sheetRuleId ? rules.find((r) => r.id === sheetRuleId) : undefined;
        if (!rule) return null;
        const cat = categoryById.get(rule.category_id);
        return (
          <ActionSheet
            open
            onClose={() => setSheetRuleId(null)}
            title={rule.pattern}
            subtitle={`Rule #${rule.priority}`}
            actions={[
              { label: "Edit rule", icon: Pencil, onSelect: () => setEditor({ rule }) },
              { label: "Delete rule", icon: Trash2, destructive: true, onSelect: () => askDeleteRule(rule) },
            ]}
          >
            {toggleAlert}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3 text-base">
              <span className="text-sub">Use this rule</span>
              {ruleSwitch(rule)}
            </div>
            <DetailList
              items={[
                ["Match type", PATTERN_TYPE_LABELS[rule.pattern_type] ?? rule.pattern_type],
                ["Pattern", <span key="pattern" className="font-mono break-all">{rule.pattern}</span>],
                ["Category", <CategoryChip key="category" category={cat ?? null} emptyLabel="Unknown" />],
                !!rule.normalized_payee_override && ["Payee becomes", rule.normalized_payee_override],
                !!rule.target_account_id && ["Account", limitText(rule)],
                ["Priority", <span key="priority" className="tabular-nums">{rule.priority}</span>],
              ]}
            />
          </ActionSheet>
        );
      })()}

      {editor && (
        <RuleDialog
          rule={editor.rule}
          categories={categories}
          accounts={everyAccount.filter((a) => !a.redacted)}
          onClose={() => setEditor(null)}
          onSaved={ruleSaved}
        />
      )}

      {/* Delete confirmation */}
      {pendingDelete && (
        <Dialog
          title={`Delete the rule for ${pendingDelete.pattern}?`}
          size="sm"
          onClose={() => setPendingDelete(null)}
          footer={
            <>
              <button type="button" onClick={() => setPendingDelete(null)} className={secondaryButton}>
                Keep it
              </button>
              <button
                type="button"
                onClick={handleDeleteRule}
                disabled={isDeleting}
                className={`${primaryButton} disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {isDeleting ? "Deleting…" : "Delete for good"}
              </button>
            </>
          }
        >
          <p className="text-base text-sub">
            Statements matching it will no longer be filed under a category automatically. Transactions already
            categorized stay as they are.
          </p>
          {deleteError && (
            <p role="alert" className="mt-4 text-base text-negative break-words">
              {deleteError}
            </p>
          )}
        </Dialog>
      )}
    </div>
  );
};
