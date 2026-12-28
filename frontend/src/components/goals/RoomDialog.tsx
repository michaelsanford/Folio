import React, { useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "../../services/api";
import type { RoomPlanName } from "../../types";
import { Dialog } from "../common/Dialog";
import { NumberField } from "../common/NumberField";
import { inputClass, labelText, primaryButton, secondaryButton } from "../common/ui";

const FIRST_YEAR: Record<RoomPlanName, number> = { TFSA: 2009, FHSA: 2023, RRSP: 2009 };

const WHERE: Record<RoomPlanName, string> = {
  TFSA: "Find your room as of January 1 in CRA My Account.",
  FHSA: "Find your room as of January 1 in CRA My Account or on your notice of assessment.",
  RRSP: "Find “Your available contribution room” in CRA My Account or on your notice of assessment.",
};

interface RoomDialogProps {
  plan: RoomPlanName;
  year: number;
  onClose: () => void;
  /** After a figure was saved or removed. */
  onChanged: () => void;
}

/** Enter, change or remove your own room from your CRA notice. */
export const RoomDialog: React.FC<RoomDialogProps> = ({ plan: initialPlan, year: initialYear, onClose, onChanged }) => {
  const uid = useId();
  const [plan, setPlan] = useState<RoomPlanName>(initialPlan);
  const [year, setYear] = useState(initialYear);
  const [amount, setAmount] = useState<number | null>(null);
  const [saved, setSaved] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A late answer must not replace what was typed.
  const typed = useRef(false);

  const lastYear = Math.max(new Date().getFullYear() + 1, initialYear);
  const years = Array.from({ length: lastYear - FIRST_YEAR[plan] + 1 }, (_, i) => lastYear - i);

  useEffect(() => {
    let cancelled = false;
    typed.current = false;
    setSaved(null);
    setAmount(null);
    api.myRoom
      .get(year)
      .then((data) => {
        if (cancelled) return;
        const found = data.plans.find((p) => p.plan === plan)?.room ?? null;
        setSaved(found);
        if (!typed.current) setAmount(found);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [plan, year]);

  const run = async (work: () => Promise<unknown>, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      onChanged();
      onClose();
    } catch (err) {
      setError(`${failure} ${errorMessage(err)}`);
      setBusy(false);
    }
  };

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (amount === null) {
      setError("Enter an amount. 0 is fine.");
      return;
    }
    void run(() => api.myRoom.save(plan, year, amount), "Couldn't save your room.");
  };

  return (
    <Dialog
      title="Room from your CRA notice"
      description="Only you can see this. Connected AI apps can't."
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          {saved !== null && (
            <button
              type="button"
              onClick={() => void run(() => api.myRoom.remove(plan, year), "Couldn't remove your room.")}
              disabled={busy}
              className={`${secondaryButton} mr-auto`}
            >
              Remove
            </button>
          )}
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" form={`${uid}-room`} disabled={busy} className={primaryButton}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id={`${uid}-room`} onSubmit={save} className="flex flex-col gap-4">
        {error && (
          <p role="alert" className="p-3 rounded-lg bg-negative-subtle text-base md:text-sm text-negative break-words">
            {error}
          </p>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor={`${uid}-plan`} className={`block ${labelText} mb-1`}>Plan</label>
            <select
              id={`${uid}-plan`}
              value={plan}
              onChange={(e) => {
                const next = e.target.value as RoomPlanName;
                setPlan(next);
                setYear((y) => Math.max(y, FIRST_YEAR[next]));
                setError(null);
              }}
              className={inputClass}
            >
              {(Object.keys(FIRST_YEAR) as RoomPlanName[]).map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${uid}-year`} className={`block ${labelText} mb-1`}>Year</label>
            <select
              id={`${uid}-year`}
              value={year}
              onChange={(e) => {
                setYear(Number(e.target.value));
                setError(null);
              }}
              className={inputClass}
            >
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
        </div>
        <div>
          <label htmlFor={`${uid}-amount`} className={`block ${labelText} mb-1`}>Room (CAD)</label>
          <NumberField
            id={`${uid}-amount`}
            data-autofocus
            aria-describedby={`${uid}-where`}
            step="0.01"
            min="0"
            value={amount}
            onValueChange={(v) => {
              typed.current = true;
              setAmount(v);
            }}
            className={`${inputClass} tabular-nums`}
          />
          <p id={`${uid}-where`} className="mt-1 text-sm text-sub break-words">
            {WHERE[plan]}
          </p>
        </div>
      </form>
    </Dialog>
  );
};
