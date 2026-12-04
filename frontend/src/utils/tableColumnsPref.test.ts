import { afterEach, describe, expect, it } from "vitest";
import { getTableColumns, setShownColumns, setTableColumns } from "./tableColumnsPref";

afterEach(() => setTableColumns({}));

describe("tableColumnsPref", () => {
  it("remembers a table's shown columns and persists them", () => {
    setShownColumns("ledger", ["member", "bank"]);
    expect(getTableColumns()).toEqual({ ledger: ["member", "bank"] });
    expect(JSON.parse(localStorage.getItem("folio.table.columns")!)).toEqual({ ledger: ["member", "bank"] });
  });

  it("keeps an empty choice (every optional column off) distinct from no choice", () => {
    setShownColumns("ledger", []);
    expect(getTableColumns()).toEqual({ ledger: [] });
  });

  it("drops unknown tables, bad ids and duplicates from a stored copy", () => {
    setTableColumns({ ledger: ["notes", "notes", "Bad Id", 3], budget: ["x"] });
    expect(getTableColumns()).toEqual({ ledger: ["notes"] });
    setTableColumns("nonsense");
    expect(getTableColumns()).toEqual({});
  });
});
