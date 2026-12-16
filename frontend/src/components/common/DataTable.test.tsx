import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { DataTable, resolveShown, type Column, type RowId } from "./DataTable";
import { Money } from "./Money";

afterEach(cleanup);

interface Tx {
  id: string;
  payee: string;
  bank: string;
  person: string;
  notes: string;
  amount: number;
}

const ROWS: Tx[] = [
  { id: "1", payee: "Metro", bank: "METRO PLUS #224", person: "Sarah", notes: "Weekly shop", amount: -78.4 },
  { id: "2", payee: "Payroll", bank: "HEALTHCARE PAYROLL", person: "Sarah", notes: "", amount: 2420 },
];

const COLUMNS: Column<Tx>[] = [
  {
    key: "payee",
    label: "Payee",
    render: (r, shown) => (
      <>
        <span>{r.payee}</span>
        {shown.bank ? <span className="font-mono">{r.bank}</span> : null}
      </>
    ),
  },
  { key: "person", label: "Person", optional: true, render: (r) => r.person },
  { key: "notes", label: "Notes", optional: true, defaultShown: false, priority: 3, render: (r) => r.notes || "—" },
  { key: "amount", label: "Amount", align: "right", render: (r) => <Money value={r.amount} signed /> },
];

function Harness({ onSelection = vi.fn() }: { onSelection?: (ids: Set<RowId>) => void }) {
  const [shown, setShown] = useState<string[] | null>(null);
  const [bulk, setBulk] = useState(false);
  const [selected, setSelected] = useState<Set<RowId>>(new Set());
  return (
    <DataTable
      caption="Transactions"
      columns={COLUMNS}
      rows={ROWS}
      details={[{ id: "bank", label: "Bank text" }]}
      shown={shown}
      onShownChange={setShown}
      selectable
      bulkEdit={bulk}
      onBulkEditChange={setBulk}
      selected={selected}
      onSelectionChange={(ids) => {
        setSelected(ids);
        onSelection(ids);
      }}
      bulkActions={<button type="button">Set category</button>}
      rowLabel={(r) => `Select ${r.payee}`}
      rowActions={[{ icon: Pencil, label: (r) => `Edit ${r.payee}`, onSelect: () => {} }]}
    />
  );
}

const showGroup = () => screen.getByRole("group", { name: "Show columns" });
const headers = () => screen.getAllByRole("columnheader").map((h) => h.textContent);

describe("DataTable", () => {
  it("starts optional columns shown unless they default off, and details shown", () => {
    render(<Harness />);
    expect(headers()).toEqual(["Payee", "Person", "Amount", "Actions"]);
    expect(screen.getByText("METRO PLUS #224")).toBeDefined();
    const chips = within(showGroup()).getAllByRole("button");
    expect(chips.map((c) => [c.textContent, c.getAttribute("aria-pressed")])).toEqual([
      ["Person", "true"],
      ["Notes", "false"],
      ["Bank text", "true"],
    ]);
  });

  it("toggles columns and cell details from the Show chips", () => {
    render(<Harness />);
    fireEvent.click(within(showGroup()).getByRole("button", { name: "Notes" }));
    expect(headers()).toContain("Notes");
    fireEvent.click(within(showGroup()).getByRole("button", { name: "Person" }));
    expect(headers()).not.toContain("Person");
    fireEvent.click(within(showGroup()).getByRole("button", { name: "Bank text" }));
    expect(screen.queryByText("METRO PLUS #224")).toBeNull();
  });

  it("shows checkboxes only in bulk edit, and clears the selection when it's turned off", () => {
    const onSelection = vi.fn();
    render(<Harness onSelection={onSelection} />);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    const toggle = screen.getByRole("button", { name: "Bulk edit" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Metro" }));
    expect(screen.getByRole("status").textContent).toBe("1 selected");
    fireEvent.click(toggle);
    expect(onSelection).toHaveBeenLastCalledWith(new Set());
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    fireEvent.click(toggle);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows bulk actions only while rows are selected", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    expect(screen.queryByRole("button", { name: "Set category" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("status").textContent).toBe("2 selected");
    expect(screen.getByRole("button", { name: "Set category" })).toBeDefined();
  });

  it("right-aligns money columns in a money stack and names row actions", () => {
    const { container } = render(<Harness />);
    expect(container.querySelector("table")!.className).toContain("money-stack");
    const amountHeader = screen.getByRole("columnheader", { name: "Amount" });
    expect(amountHeader.className).toContain("text-right");
    expect(screen.getByRole("button", { name: "Edit Metro" }).getAttribute("title")).toBe("Edit Metro");
  });

  it("hides priority 3 columns by container query, not by removing them", () => {
    render(<Harness />);
    fireEvent.click(within(showGroup()).getByRole("button", { name: "Notes" }));
    expect(screen.getByRole("columnheader", { name: "Notes" }).className).toContain("@max-[720px]:hidden");
  });

  it("resolves the stored choice over defaults", () => {
    const opts = [{ id: "a" }, { id: "b", defaultShown: false }];
    expect(resolveShown(opts, null)).toEqual({ a: true, b: false });
    expect(resolveShown(opts, ["b"])).toEqual({ a: false, b: true });
  });
});

describe("DataTable headers", () => {
  it("uses th scope=col and exposes sort state as aria-sort on sortable headers", () => {
    const onSort = vi.fn();
    render(
      <DataTable
        caption="Tx"
        columns={[
          { key: "payee", label: "Payee", sortable: true, render: (r: Tx) => r.payee },
          { key: "person", label: "Person", render: (r: Tx) => r.person },
        ]}
        rows={ROWS}
        rowLabel={(r) => r.payee}
        sortKey="payee"
        sortDirection="desc"
        onSortChange={onSort}
      />,
    );
    const payee = screen.getByRole("columnheader", { name: "Payee" });
    expect(payee.getAttribute("scope")).toBe("col");
    expect(payee.getAttribute("aria-sort")).toBe("descending");
    expect(screen.getByRole("columnheader", { name: "Person" }).getAttribute("aria-sort")).toBeNull();
    fireEvent.click(within(payee).getByRole("button", { name: "Payee" }));
    expect(onSort).toHaveBeenCalledWith("payee");
  });
});
