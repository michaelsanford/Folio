import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { BillsSection } from "./BillsSection";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";
import { todayIsoDate } from "../../utils/format";
import type { Account, Bill, BillsResponse, Category } from "../../types";

const bill = (name: string, patch: Partial<Bill> = {}): Bill => ({
  id: null,
  account_id: "acc-chq",
  account_name: "Everyday chequing",
  item_key: name.toLowerCase(),
  name,
  category_id: null,
  amount: 20,
  currency: "CAD",
  cadence: "MONTHLY",
  status: "FOUND",
  next_date: "2027-01-15",
  last_date: "2026-12-15",
  yearly_cost: 240,
  amount_varies: false,
  previous_amount: null,
  increased_on: null,
  has_stopped: false,
  charge_count: 6,
  ...patch,
});

const netflix = bill("Netflix", {
  amount: 17.99,
  previous_amount: 15.99,
  increased_on: "2026-11-03",
  next_date: "2027-01-03",
});
const hydro = bill("Hydro", { id: "b-hydro", status: "CONFIRMED", amount: 84, yearly_cost: 1008, amount_varies: true });
const rent = bill("Rent", { id: "b-rent", status: "MANUAL", amount: 1800, next_date: "2027-01-01" });
const gym = bill("Gym", { has_stopped: true });
const bakery = bill("Bakery", { id: "b-bakery", status: "DISMISSED" });

const response = (items: Bill[], patch: Partial<BillsResponse> = {}): BillsResponse => ({
  items,
  monthly_total: 1921.99,
  yearly_total: 23063.88,
  currency: "CAD",
  unconverted_currencies: [],
  ...patch,
});

const account = (id: string, name: string, type: string, is_active = true) =>
  ({ id, name, type, is_active, currency: "CAD" }) as Account;

const utilities = { id: "cat-util", name: "Utilities", type: "EXPENSE", color: "teal", icon: "zap" } as Category;
const pay = { id: "cat-pay", name: "Salary", type: "INCOME", color: "teal", icon: "zap" } as Category;

const serve = (...items: Bill[]) => vi.spyOn(api, "getBills").mockResolvedValue(response(items));
const show = () => render(<BillsSection categories={[utilities, pay]} />);
const button = (name: string) => screen.getByRole("button", { name });
const choose = (dialog: HTMLElement, label: RegExp, option: RegExp | string) => {
  fireEvent.click(within(dialog).getByRole("button", { name: label }));
  fireEvent.click(within(dialog).getByRole("option", { name: option }));
};
const type = (dialog: HTMLElement, label: string, value: string) =>
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

beforeEach(() => {
  mockViewport("desktop");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearSession();
});

describe("the bills list", () => {
  it("shows totals, sorts by next date and groups stopped and dismissed bills, collapsed", async () => {
    serve(hydro, netflix, gym, bakery, rent);
    show();
    const table = await screen.findByRole("table");
    const names = within(table)
      .getAllByRole("rowheader")
      .map((h) => h.querySelector("[data-bill]")?.textContent);
    expect(names).toEqual(["Rent", "Netflix", "Hydro"]);
    expect(document.body.textContent).toContain("$1,921.99");
    expect(document.body.textContent).toContain("$23,063.88");
    const groups = document.querySelectorAll("details");
    expect(Array.from(groups).map((d) => d.querySelector("summary")?.textContent)).toEqual([
      "Stopped (1)",
      "Not bills (1)",
    ]);
    expect(Array.from(groups).some((d) => d.open)).toBe(false);
    expect(groups[0].textContent).toContain("Gym");
    expect(groups[1].textContent).toContain("Bakery");
    expect(document.body.textContent).not.toContain("Not included");
  });

  it("words a varying amount, a price increase and a found bill", async () => {
    serve(hydro, netflix);
    show();
    const table = await screen.findByRole("table");
    expect(table.textContent).toContain("about $84");
    expect(table.textContent).toContain("about $1,008");
    expect(table.textContent).not.toContain("$84.00");
    expect(table.textContent).toContain("Up from $15.99 to $17.99 since November 3, 2026");
    expect(table.querySelector('[data-glyph="ticker_up"]')).not.toBeNull();
    expect(within(table).getAllByText("Found in your history")).toHaveLength(1);
    expect(screen.getByText(/already count in the totals and the forecast until/)).toBeDefined();
    expect(button("Confirm: Netflix")).toBeDefined();
    expect(button("Not a bill: Netflix")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit: Netflix" })).toBeNull();
  });

  it("names what the totals leave out and hides empty groups", async () => {
    vi.spyOn(api, "getBills").mockResolvedValue(response([rent], { unconverted_currencies: ["USD", "EUR"] }));
    show();
    expect(await screen.findByText("Not included: bills in USD and EUR (no exchange rate yet).")).toBeDefined();
    expect(document.querySelector("details")).toBeNull();
  });

  it("uses a stacked list on a phone", async () => {
    mockViewport("phone");
    serve(netflix, rent);
    show();
    const list = await screen.findByRole("list", { name: "Active bills" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("explains an empty page", async () => {
    serve();
    show();
    expect(await screen.findByText("No bills found yet")).toBeDefined();
    expect(document.body.textContent).toContain("at least three regular charges in the last 13 months");
  });

  it("shows loading, then an error with Retry", async () => {
    const get = vi.spyOn(api, "getBills").mockRejectedValueOnce(new Error("boom")).mockResolvedValue(response([rent]));
    show();
    expect(screen.getByText("Loading bills…")).toBeDefined();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load your bills");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("table")).toBeDefined();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("offers a viewer no way to change anything", async () => {
    setSession({ can_edit: false, role: "VIEWER" } as never, [], null, false);
    serve(netflix, hydro, rent, bakery);
    show();
    await screen.findByRole("table");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});

describe("row actions", () => {
  it("confirms once on a double click, keeps focus on the bill and says so", async () => {
    const get = serve(netflix);
    const sent = deferred<Bill>();
    const decide = vi.spyOn(api, "decideBill").mockReturnValue(sent.promise);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Confirm: Netflix"));
    fireEvent.click(button("Confirm: Netflix"));
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ account_id: "acc-chq", item_key: "netflix", status: "CONFIRMED" });

    get.mockResolvedValue(response([{ ...netflix, id: "b-n", status: "CONFIRMED" }]));
    await act(async () => sent.resolve(netflix));
    expect(await screen.findByRole("button", { name: "Edit: Netflix" })).toBeDefined();
    expect(screen.getByText("Netflix is confirmed as a bill.").getAttribute("role")).toBe("status");
    expect(document.activeElement?.textContent).toBe("Netflix");
  });

  it("marks one as not a bill and moves focus to the next one", async () => {
    const get = serve(netflix, hydro);
    const decide = vi.spyOn(api, "decideBill").mockResolvedValue(netflix);
    show();
    await screen.findByRole("table");
    get.mockResolvedValue(response([{ ...netflix, id: "b-n", status: "DISMISSED" }, hydro]));
    fireEvent.click(button("Not a bill: Netflix"));
    await screen.findByText("Netflix is now under Not bills.");
    expect(decide).toHaveBeenCalledWith({ account_id: "acc-chq", item_key: "netflix", status: "DISMISSED" });
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Hydro"));
  });

  it("restores a dismissed bill and undoes a confirmation without asking", async () => {
    serve(hydro, bakery);
    const remove = vi.spyOn(api, "deleteBill").mockResolvedValue(undefined);
    show();
    await screen.findByRole("table");
    fireEvent.click(screen.getByText("Not bills (1)"));
    fireEvent.click(button("Restore: Bakery"));
    await screen.findByText("Bakery is restored.");
    fireEvent.click(button("Undo confirmation: Hydro"));
    await screen.findByText("Hydro is no longer confirmed.");
    expect(remove.mock.calls).toEqual([["b-bakery"], ["b-hydro"]]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows why an action failed", async () => {
    serve(netflix);
    vi.spyOn(api, "decideBill").mockRejectedValue(new Error("boom"));
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Confirm: Netflix"));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't confirm the bill.");
  });
});

describe("adding, editing and deleting", () => {
  it("adds a bill, offering open accounts with chequing and cards first and today's date", async () => {
    serve();
    const accounts = vi.spyOn(api, "getAccounts").mockResolvedValue([
      account("acc-sav", "Savings", "SAVINGS"),
      account("acc-card", "Card", "CREDIT_CARD"),
      account("acc-old", "Old", "CHECKING", false),
      account("acc-chq", "Chequing", "CHECKING"),
    ]);
    const create = vi.spyOn(api, "createBill").mockResolvedValue(rent);
    show();
    await screen.findByText("No bills found yet");
    fireEvent.click(button("Add bill"));
    const dialog = screen.getByRole("dialog", { name: "Add bill" });
    await within(dialog).findByRole("button", { name: /^Account/ });
    expect(accounts).toHaveBeenCalledWith(true);
    expect(within(dialog).getByLabelText<HTMLInputElement>("Next date").value).toBe(todayIsoDate());

    fireEvent.click(within(dialog).getByRole("button", { name: /^Account/ }));
    expect(within(dialog).getAllByRole("option").map((o) => o.textContent)).toEqual(["Chequing", "Card", "Savings"]);
    fireEvent.click(within(dialog).getByRole("option", { name: "Card" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /^Category/ }));
    expect(within(dialog).queryByRole("option", { name: /Salary/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("option", { name: /Utilities/ }));
    type(dialog, "Name", " Internet ");
    type(dialog, "Amount", "75.5");
    type(dialog, "Next date", "2027-02-01");
    choose(dialog, /^How often/, "Quarterly");
    fireEvent.submit(dialog.querySelector("form")!);
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith({
      account_id: "acc-card",
      name: "Internet",
      category_id: "cat-util",
      amount: 75.5,
      cadence: "QUARTERLY",
      next_date: "2027-02-01",
    });
  });

  it("lets a confirmed bill change only its name, category and how often", async () => {
    serve(hydro);
    const update = vi.spyOn(api, "updateBill").mockResolvedValue(hydro);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Edit: Hydro"));
    const dialog = screen.getByRole("dialog", { name: "Edit bill" });
    expect(within(dialog).queryByLabelText("Amount")).toBeNull();
    expect(within(dialog).queryByLabelText("Next date")).toBeNull();
    type(dialog, "Name", "Hydro Ottawa");
    choose(dialog, /^How often/, "Every two months");
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("b-hydro", {
        name: "Hydro Ottawa",
        category_id: null,
        cadence: "BIMONTHLY",
      })
    );
  });

  it("sends the date of a bill entered by hand only when it was changed", async () => {
    serve(rent);
    const update = vi.spyOn(api, "updateBill").mockResolvedValue(rent);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Edit: Rent"));
    const dialog = screen.getByRole("dialog", { name: "Edit bill" });
    type(dialog, "Next date", "2027-01-15");
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(update.mock.calls[0]?.[1]).toMatchObject({ next_date: "2027-01-15" }));
  });

  it("lets a bill entered by hand change amount and date too, and keeps server errors in the dialog", async () => {
    serve(rent);
    const update = vi.spyOn(api, "updateBill").mockRejectedValueOnce(new Error("boom")).mockResolvedValue(rent);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Edit: Rent"));
    const dialog = screen.getByRole("dialog", { name: "Edit bill" });
    type(dialog, "Amount", "");
    fireEvent.submit(dialog.querySelector("form")!);
    expect(within(dialog).getByRole("alert").textContent).toContain("greater than zero");
    type(dialog, "Amount", "1850");
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("Couldn't save the bill."));
    fireEvent.submit(dialog.querySelector("form")!);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(update).toHaveBeenLastCalledWith("b-rent", {
      name: "Rent",
      category_id: null,
      cadence: "MONTHLY",
      amount: 1850,
    });
  });

  it("asks before deleting a bill entered by hand", async () => {
    const get = serve(rent);
    const remove = vi.spyOn(api, "deleteBill").mockResolvedValue(undefined);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Delete: Rent"));
    const dialog = screen.getByRole("dialog", { name: "Delete Rent?" });
    expect(remove).not.toHaveBeenCalled();
    get.mockResolvedValue(response([]));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete bill" }));
    await screen.findByText("Deleted Rent.");
    expect(remove).toHaveBeenCalledWith("b-rent");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Bills" })));
  });

  it("ignores a reply that arrives after its dialog was closed", async () => {
    const get = serve(rent, hydro);
    const sent = deferred<void>();
    vi.spyOn(api, "deleteBill").mockReturnValue(sent.promise);
    show();
    await screen.findByRole("table");
    fireEvent.click(button("Delete: Rent"));
    fireEvent.click(screen.getByRole("button", { name: "Delete bill" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    fireEvent.click(button("Edit: Hydro"));
    await act(async () => sent.resolve());
    expect(screen.getByRole("dialog", { name: "Edit bill" })).toBeDefined();
    expect(get).toHaveBeenCalledTimes(2);
  });
});
