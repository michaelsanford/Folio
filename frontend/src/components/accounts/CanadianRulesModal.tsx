import React, { useId } from "react";
import { ExternalLink } from "lucide-react";
import type { AccountType } from "../../types";
import { getAccountTypeMeta, CANADIAN_ACCOUNT_TYPES } from "../../constants/canadianAccountTypes";
import { Dialog } from "../common/Dialog";
import { secondaryButton } from "../common/ui";

interface CanadianRulesModalProps {
  accountType: AccountType;
  isOpen: boolean;
  onClose: () => void;
  onSelectType?: (type: AccountType) => void;
}

export const CanadianRulesModal: React.FC<CanadianRulesModalProps> = ({
  accountType,
  isOpen,
  onClose,
  onSelectType,
}) => {
  const switcherId = useId();
  if (!isOpen) return null;

  const meta = getAccountTypeMeta(accountType);

  return (
    <Dialog
      onClose={onClose}
      size="lg"
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{meta.name}</span>
          <span className="rounded-md px-1.5 py-0.5 text-sm font-mono font-normal bg-surface-subtle text-sub">
            {meta.badge}
          </span>
        </span>
      }
      description={meta.description}
      footer={
        <button type="button" onClick={onClose} className={secondaryButton}>
          Close
        </button>
      }
    >
      <div className="space-y-8 text-base">
        {/* Key CRA & Regulatory Rules */}
        <div>
          <h3 className="text-base font-semibold text-main mb-3">Key rules</h3>
          <ul className="space-y-2">
            {meta.keyRules.map((rule, idx) => (
              <li key={idx} className="flex items-start gap-3 text-base text-sub">
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-[var(--text-secondary)] mt-2.5 shrink-0" />
                <span className="leading-relaxed min-w-0 break-words">{rule}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Official Government Documentation */}
        {meta.craUrl && (
          <div className="p-4 rounded-lg bg-surface-subtle flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-base font-semibold text-main">Government of Canada guide</div>
              <div className="text-sm text-sub mt-0.5">CRA and FCAC guidelines and limits</div>
            </div>

            <a
              href={meta.craUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`${secondaryButton} shrink-0`}
            >
              <span>Canada.ca</span>
              <ExternalLink className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        )}

        {/* Quick Account Switcher */}
        <div>
          <h3 id={switcherId} className="text-base font-semibold text-main mb-3">
            Other account types
          </h3>
          <div role="group" aria-labelledby={switcherId} className="flex flex-wrap gap-1">
            {Object.values(CANADIAN_ACCOUNT_TYPES).map((item) => (
              <button
                key={item.type}
                type="button"
                onClick={() => (onSelectType ? onSelectType(item.type) : undefined)}
                aria-pressed={item.type === meta.type}
                className={`min-h-11 md:min-h-9 px-3 rounded-lg text-base md:text-sm break-words transition-colors cursor-pointer ${
                  item.type === meta.type
                    ? "bg-accent-subtle text-accent-subtle font-semibold"
                    : "text-sub hover:text-main bg-surface-hover"
                }`}
              >
                {item.shortName}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
};
