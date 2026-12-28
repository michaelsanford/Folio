import React from "react";
import { Dialog } from "../common/Dialog";
import { primaryButton, secondaryButton } from "../common/ui";

interface Props {
  onKeep: () => void;
  onChange: () => void;
}

/** Asked before a reconciled transaction's amount, date or account changes. */
export const ReconciledConfirm: React.FC<Props> = ({ onKeep, onChange }) => (
  <Dialog
    title="Change a reconciled transaction?"
    onClose={onKeep}
    dismissOnBackdrop={false}
    size="sm"
    footer={
      <>
        <button type="button" data-autofocus onClick={onKeep} className={secondaryButton}>
          Keep as it is
        </button>
        <button type="button" onClick={onChange} className={primaryButton}>
          Change anyway
        </button>
      </>
    }
  >
    <p className="text-base text-main break-words">
      This transaction was checked against a statement. Changing its amount, date or account means that statement may no
      longer match, and it will need reconciling again.
    </p>
  </Dialog>
);
