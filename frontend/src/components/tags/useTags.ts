import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../services/api";
import type { Tag } from "../../types";

export const byName = (a: Tag, b: Tag) => a.name.localeCompare(b.name);

/** The household's tags. `tags` is null until the first load answers. */
export function useTags() {
  const [tags, setTags] = useState<Tag[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const loaded = await api.getTags();
      setTags([...loaded].sort(byName));
      setError(null);
    } catch (err) {
      setError(`Couldn't load the tags. ${errorMessage(err)}`);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** A tag just made: usable before any reload. */
  const add = useCallback(
    (tag: Tag) => setTags((all) => [...(all ?? []).filter((t) => t.id !== tag.id), tag].sort(byName)),
    [],
  );

  return { tags, error, reload, add };
}

export type TagList = ReturnType<typeof useTags>;
