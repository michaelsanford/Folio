import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { PastValuesSection } from "./PastValuesSection";
import { AccountsManagerView } from "./AccountsManagerView";
import { api, ApiError } from "../../services/api";
import { localIsoDate } from "../../utils/format";
import type { Account, AccountType, AccountValuation } from "../../types";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  api: {
    getAccountValuations: vi.fn(),
    saveAccountValuation: vi.fn(),
    deleteAccountValuation: vi.fn(),
    updateAccount: vi.fn(),
  },
}));

const bought: AccountValuation = { id: "v1", as_of_date: "2021-03-01", value: 440000, note: "Purchase price", is_current: false };
const now: AccountValuation = { id: null, as_of_date: "2026-01-15", value: 500000, note: null, is_current: true };

const account = (type: AccountType = "REAL_ESTATE"): Account => ({
  id: "home",
  name: "Home",
  type,
  currency: "CAD",
  current_balance: 500000,
  balance_anchor_date: "2026-01-15",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const renderSection = async (props: Partial<React.ComponentProps<typeof PastValuesSection>> = {}) => {
  const onChanged = vi.fn();
  render(<PastValuesSection account={account()} canEdit onChanged={onChanged} {...props} />);
  await screen.findByText("Purchase price");
  return onChanged;
};

const openForm = () => {
  fireEvent.click(screen.getByRole("button", { name: "Add value" }));
  return within(screen.getByRole("dialog", { name: "Add value" }));
};
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.submit(screen.getByLabelText("Date").closest("form")!);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getAccountValuations).mockResolvedValue([bought, now]);
  vi.mocked(api.updateAccount).mockResolvedValue({} as never);
});

describe("PastValuesSection", () => {
  it("lists values and lets only past ones be deleted", async () => {
    await renderSection();
    expect(api.getAccountValuations).toHaveBeenCalledWith("home");
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("440,000");
    expect(rows[1].textContent).toContain("Current value");
    expect(within(rows[1]).queryByRole("button")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete the $440,000 value on Mar 1, 2021" })).toBeDefined();
  });

  it("is read-only for a viewer", async () => {
    await renderSection({ canEdit: false });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers a retry when the values can't be loaded", async () => {
    vi.mocked(api.getAccountValuations).mockRejectedValueOnce(new ApiError("Busy.", 503));
    render(<PastValuesSection account={account()} canEdit onChanged={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load past values. Busy.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Purchase price")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("adds a value, reloads the list and reports the change", async () => {
    vi.mocked(api.saveAccountValuation).mockResolvedValue({ ...bought, id: "v2" });
    const onChanged = await renderSection();
    openForm();
    fill("Date", "2023-06-30");
    fill("Value", "700000.5");
    fill("Note (optional)", "  Appraisal ");
    save();
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(null));
    expect(api.saveAccountValuation).toHaveBeenCalledWith("home", {
      as_of_date: "2023-06-30",
      value: 700000.5,
      note: "Appraisal",
    });
    expect(api.getAccountValuations).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("needs a date that isn't in the future and a value", async () => {
    await renderSection();
    const dialog = openForm();
    save();
    expect(dialog.getAllByRole("alert").map((e) => e.textContent)).toEqual([
      "Enter the date.",
      "Enter what it was worth.",
    ]);
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    fill("Date", localIsoDate(tomorrow));
    fill("Value", "1");
    save();
    expect(dialog.getByRole("alert").textContent).toBe("The date can't be in the future.");
    expect(api.saveAccountValuation).not.toHaveBeenCalled();
  });

  it("says when a date replaces a value or becomes the current one", async () => {
    await renderSection();
    const dialog = openForm();
    fill("Date", "2021-03-01");
    expect(dialog.getByText("This replaces the value already entered for this date.")).toBeDefined();
    fill("Date", "2026-01-15");
    expect(dialog.getByText("This becomes the current value.")).toBeDefined();
  });

  it("keeps the form open with the reason when saving fails", async () => {
    vi.mocked(api.saveAccountValuation).mockRejectedValue(new ApiError("2021 is closed.", 409));
    const onChanged = await renderSection();
    const dialog = openForm();
    fill("Date", "2021-05-01");
    fill("Value", "1");
    save();
    expect((await dialog.findByRole("alert")).textContent).toBe("Couldn't save the value. 2021 is closed.");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("deletes a value after a confirmation, and says why when it can't", async () => {
    vi.mocked(api.deleteAccountValuation).mockRejectedValueOnce(new ApiError("Busy.", 409)).mockResolvedValue(undefined);
    const onChanged = await renderSection();
    fireEvent.click(screen.getByRole("button", { name: /^Delete the/ }));
    expect(api.deleteAccountValuation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete value" }));
    expect(await screen.findByText("Couldn't delete the value. Busy.")).toBeDefined();
    expect(onChanged).not.toHaveBeenCalled();

    vi.mocked(api.getAccountValuations).mockResolvedValue([now]);
    fireEvent.click(screen.getByRole("button", { name: "Delete value" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(null));
    expect(api.deleteAccountValuation).toHaveBeenLastCalledWith("home", "v1");
    expect(screen.queryByText("Purchase price")).toBeNull();
  });
});

describe("Past values in the Edit account dialog", () => {
  const openEdit = (type: AccountType) => {
    const onAccountsModified = vi.fn();
    render(<AccountsManagerView accounts={[account(type)]} householdMembers={[]} onAccountsModified={onAccountsModified} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
    return onAccountsModified;
  };

  it.each<AccountType>(["REAL_ESTATE", "VEHICLE_ASSET", "OTHER_ASSET"])("shows for %s", async (type) => {
    openEdit(type);
    expect(screen.getByRole("heading", { name: "Past values" })).toBeDefined();
    expect(await screen.findByText("Purchase price")).toBeDefined();
  });

  it("doesn't show for other accounts or when adding one", () => {
    openEdit("SAVINGS");
    expect(screen.queryByRole("heading", { name: "Past values" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Add account" })[0]);
    expect(screen.queryByRole("heading", { name: "Past values" })).toBeNull();
    expect(api.getAccountValuations).not.toHaveBeenCalled();
  });

  it("refreshes the app and moves the form on when the current value changed", async () => {
    vi.mocked(api.saveAccountValuation).mockResolvedValue({ ...now, as_of_date: "2026-02-01", value: 755000 });
    const onAccountsModified = openEdit("REAL_ESTATE");
    await screen.findByText("Purchase price");
    openForm();
    fill("Date", "2026-02-01");
    fill("Value", "755000");
    save();
    await waitFor(() => expect(onAccountsModified).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText("Current balance") as HTMLInputElement).value).toBe("755000");
    expect((screen.getByLabelText("As of date") as HTMLInputElement).value).toBe("2026-02-01");

    // Saving the account afterwards must not put the old balance back.
    fireEvent.submit(document.getElementById("account-form")!);
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(vi.mocked(api.updateAccount).mock.calls[0][1]).not.toHaveProperty("current_balance");
  });

  it("keeps a balance being typed when the current value changed", async () => {
    vi.mocked(api.saveAccountValuation).mockResolvedValue({ ...now, as_of_date: "2026-02-01", value: 755000 });
    const onAccountsModified = openEdit("REAL_ESTATE");
    await screen.findByText("Purchase price");
    fill("Current balance", "740000");
    openForm();
    fill("Date", "2026-02-01");
    fill("Value", "755000");
    save();
    await waitFor(() => expect(onAccountsModified).toHaveBeenCalled());
    expect((screen.getByLabelText("Current balance") as HTMLInputElement).value).toBe("740000");
  });
});
