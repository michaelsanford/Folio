import React, { useEffect, useId, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import type { Tag } from "../../types";
import { useCanEdit } from "../../hooks/useSession";
import { categoryColor, type CategoryColor } from "../../constants/categoryStyle";
import { ColorSwatches } from "../common/CategoryStylePicker";
import { Dialog } from "../common/Dialog";
import {
  dangerIconButton,
  fieldLabel,
  iconButton,
  inputClass,
  loneText,
  pageStack,
  primaryButton,
  secondaryButton,
} from "../common/ui";
import { TagChip } from "./TagChip";
import { MAX_TAG_NAME } from "./TagField";
import { useTags } from "./useTags";

type Action = { kind: "add" } | { kind: "edit" | "delete"; tag: Tag };

const Failure: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <p role="alert" className="text-base md:text-sm text-negative break-words">
      {message}
    </p>
  ) : null;

const TagDialog: React.FC<{ tag: Tag | null; onClose: () => void; onSaved: () => void }> = ({ tag, onClose, onSaved }) => {
  const formId = useId();
  const nameId = useId();
  const [name, setName] = useState(tag?.name ?? "");
  const [color, setColor] = useState<CategoryColor>(categoryColor(tag?.color));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Give the tag a name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (tag) await api.updateTag(tag.id, { name: trimmed, color });
      else await api.createTag({ name: trimmed, color });
      onSaved();
    } catch (err) {
      setError(`Couldn't save the tag. ${errorMessage(err)}`);
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={tag ? "Edit tag" : "Add tag"}
      size="sm"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" form={formId} disabled={saving} className={primaryButton}>
            {saving ? "Saving…" : tag ? "Save changes" : "Add tag"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-5">
        <Failure message={error} />
        <div>
          <label htmlFor={nameId} className={fieldLabel}>
            Name
          </label>
          <input
            id={nameId}
            type="text"
            maxLength={MAX_TAG_NAME}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>
        <ColorSwatches value={color} onSelect={setColor} />
      </form>
    </Dialog>
  );
};

const DeleteTagDialog: React.FC<{ tag: Tag; onClose: () => void; onDone: () => void }> = ({ tag, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteTag(tag.id);
      onDone();
    } catch (err) {
      setError(`Couldn't delete the tag. ${errorMessage(err)}`);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Delete ${tag.name}?`}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Keep it
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={busy}
            className={`${primaryButton} h-auto md:h-auto min-h-11 py-1 break-words`}
          >
            {busy ? "Deleting…" : "Delete tag"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-base text-sub break-words">
        <p className="text-main">
          The tag comes off every transaction that has it, including any you can’t see. The transactions stay.
        </p>
        <p>This can't be undone.</p>
        <Failure message={error} />
      </div>
    </Dialog>
  );
};

/** Manage tags, beside Categories. */
export const TagsSection: React.FC = () => {
  const canEdit = useCanEdit();
  const { tags, error, reload } = useTags();
  const [action, setAction] = useState<Action | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);

  // A deleted tag's row takes focus with it: hold it here once the new list is in.
  useEffect(() => {
    if (!refocus) return;
    addRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  const close = () => setAction(null);
  const saved = () => {
    close();
    void reload();
  };
  const removed = async () => {
    close();
    await reload();
    setRefocus(true);
  };

  return (
    <div className={pageStack}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="min-w-0 flex-1 basis-60 text-base text-sub">Everyone in the household can see tag names.</p>
        {canEdit && (
          <button ref={addRef} type="button" onClick={() => setAction({ kind: "add" })} className={`${primaryButton} ml-auto`}>
            <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add tag
          </button>
        )}
      </div>

      {error && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words">{error}</span>
          <button type="button" onClick={() => void reload()} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}
      {tags === null && !error && (
        <p role="status" className={`${loneText} text-center`}>
          Loading…
        </p>
      )}
      {tags?.length === 0 && <p className={`${loneText} text-center`}>No tags yet</p>}

      {tags && tags.length > 0 && (
        <ul aria-label="Tags" className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
          {tags.map((tag) => (
            <li key={tag.id} className="min-h-12 py-1 px-1 md:px-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="min-w-0 flex-1 basis-32">
                <TagChip tag={tag} />
              </span>
              <span className="text-sm text-sub tabular-nums">
                {tag.transaction_count} {tag.transaction_count === 1 ? "transaction" : "transactions"} you can see
              </span>
              {canEdit && (
                <span className="ml-auto flex gap-1">
                  <button
                    type="button"
                    onClick={() => setAction({ kind: "edit", tag })}
                    aria-label={`Edit tag ${tag.name}`}
                    title="Edit tag"
                    className={iconButton}
                  >
                    <Pencil className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setAction({ kind: "delete", tag })}
                    aria-label={`Delete tag ${tag.name}`}
                    title="Delete tag"
                    className={dangerIconButton}
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {(action?.kind === "add" || action?.kind === "edit") && (
        <TagDialog tag={action.kind === "edit" ? action.tag : null} onClose={close} onSaved={saved} />
      )}
      {action?.kind === "delete" && <DeleteTagDialog tag={action.tag} onClose={close} onDone={removed} />}
    </div>
  );
};
