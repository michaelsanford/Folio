import React from "react";
import { TagField } from "./TagField";
import type { TagList } from "./useTags";

type Change = (change: (ids: string[]) => string[]) => void;

/** Bulk edit's "Add tags" and "Remove tags"; a tag is only ever in one of them. */
export const BulkTagFields: React.FC<{
  list: TagList;
  add: string[];
  onAddChange: Change;
  remove: string[];
  onRemoveChange: Change;
  onBusyChange: (busy: boolean) => void;
}> = ({ list, add, onAddChange, remove, onRemoveChange, onBusyChange }) => (
  <div className="flex w-full flex-wrap items-start gap-3">
    <TagField
      className="flex-1 basis-48"
      label="Add tags"
      list={list}
      value={add}
      onChange={onAddChange}
      exclude={remove}
      canCreate
      onBusyChange={onBusyChange}
    />
    <TagField className="flex-1 basis-48" label="Remove tags" list={list} value={remove} onChange={onRemoveChange} exclude={add} />
  </div>
);
