/** The ledger, filtered to what a report group counts. */
import type { ReportParams } from "../../types";
import type { RouteParams } from "../../utils/route";

/**
 * The ledger's parameters for one group, or null when the ledger can't show it:
 * it has no "untagged" filter and takes one tag at a time. A payee goes in the
 * private search key, so it never reaches the address.
 */
export function ledgerParams(query: ReportParams, id: string): RouteParams | null {
  const params: RouteParams = {
    from: query.start,
    to: query.end,
    account: query.account_id,
    person: query.member_id,
    tag: query.tag_id,
  };
  // The ledger has its own switch for uncategorized, not a category by that name.
  const setCategory = (category: string) => {
    if (category === "uncategorized") params.uncategorized = "1";
    else params.category = category;
  };
  if (query.category_id) setCategory(query.category_id);

  switch (query.group_by) {
    case "category":
      setCategory(id);
      break;
    case "payee":
      params.q = id;
      break;
    case "member":
      params.person = id;
      break;
    case "account":
      params.account = id;
      break;
    case "tag":
      if (id === "untagged" || (query.tag_id && query.tag_id !== id)) return null;
      params.tag = id;
      break;
  }
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value)) as RouteParams;
}
