import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace } from "../ledger/LedgerWorkspace";
import { ReceiptsSection } from "./ReceiptsSection";
import { prepareReceipt } from "./prepareReceipt";
import { api, ApiError } from "../../services/api";
import type { Account, Receipt, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { navigate } from "../../utils/route";

const receipt = (id: string, filename: string, content_type = "image/jpeg"): Receipt => ({
  id,
  transaction_id: "txn-1",
  filename,
  content_type,
  size_bytes: 2048,
  created_at: "2026-03-10T00:00:00Z",
});
const photo = receipt("r1", "till.jpg");
const slip = receipt("r2", "slip.pdf", "application/pdf");

const fileOf = (name: string, type: string, bytes = 10) => new File([new Uint8Array(bytes)], name, { type });
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText("Receipt files"), { target: { files } });
const section = (onCountChange = vi.fn(), maxUploadMb = 1) => {
  render(<ReceiptsSection transactionId="txn-1" maxUploadMb={maxUploadMb} onCountChange={onCountChange} />);
  return onCountChange;
};
const MB = 1024 * 1024;

/** A camera picture that encodes to `sizes` in turn. */
const stubImaging = (sizes: number[]) => {
  const bitmap = vi.fn().mockResolvedValue({ width: 4000, height: 3000, close: vi.fn() });
  vi.stubGlobal("createImageBitmap", bitmap);
  const drawn: number[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect: vi.fn(),
    drawImage: vi.fn((_b, _x, _y, w: number) => drawn.push(w)),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (done) {
    done(new Blob([new Uint8Array(sizes.shift() ?? 10)], { type: "image/jpeg" }));
  });
  return { bitmap, drawn };
};

beforeEach(() => {
  vi.spyOn(api, "getReceipts").mockResolvedValue([photo, slip]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("making a receipt fit", () => {
  it("sends a file within the limit as it is", async () => {
    const file = fileOf("a.pdf", "application/pdf", 100);
    expect(await prepareReceipt(file, 1)).toBe(file);
  });

  it("scales a big picture to a JPEG, upright, lowering quality until it fits", async () => {
    const { bitmap, drawn } = stubImaging([2 * MB, 100]);
    const out = await prepareReceipt(fileOf("IMG.PNG", "image/png", MB + 1), 1);
    expect(bitmap).toHaveBeenCalledWith(expect.anything(), { imageOrientation: "from-image" });
    expect(drawn).toEqual([2400]);
    expect([out.name, out.type, out.size]).toEqual(["IMG.jpg", "image/jpeg", 100]);
  });

  it("refuses a PDF over the limit, naming the limit", async () => {
    await expect(prepareReceipt(fileOf("a.pdf", "application/pdf", MB + 1), 1)).rejects.toThrow("The limit is 1 MB.");
  });
});

describe("receipts", () => {
  it("uploads each file, reports the count, and doesn't list a duplicate twice", async () => {
    const upload = vi
      .spyOn(api, "uploadReceipt")
      .mockResolvedValueOnce(receipt("r3", "new.jpg"))
      .mockResolvedValueOnce(photo);
    const count = section();
    await screen.findByText("till.jpg");
    const input = screen.getByLabelText<HTMLInputElement>("Receipt files");
    expect(input.accept).toBe("image/jpeg,image/png,image/webp,application/pdf");
    expect(input.multiple).toBe(true);
    expect(input.hasAttribute("capture")).toBe(false);

    choose(fileOf("new.jpg", "image/jpeg"), fileOf("till.jpg", "image/jpeg"));
    expect(screen.getByRole("status").textContent).toContain("Uploading 1 of 2: new.jpg");
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(count).toHaveBeenLastCalledWith("txn-1", 3);
  });

  it("shows an error for each file that fails, and carries on", async () => {
    vi.spyOn(api, "uploadReceipt")
      .mockRejectedValueOnce(new ApiError("That file type isn't accepted.", 415, "bad_type"))
      .mockResolvedValue(receipt("r3", "ok.jpg"));
    section();
    await screen.findByText("till.jpg");
    choose(fileOf("odd.gif", "image/gif"), fileOf("big.pdf", "application/pdf", MB + 1), fileOf("ok.jpg", "image/jpeg"));
    await screen.findByText("ok.jpg");
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts[0]).toBe("odd.gif: That file type isn't accepted.");
    expect(alerts[1]).toContain("The limit is 1 MB.");
  });

  it("stops at ten", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue(Array.from({ length: 10 }, (_, i) => receipt(`r${i}`, `${i}.jpg`)));
    section();
    await screen.findByText("10 receipts is the most.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add receipt" }).disabled).toBe(true);
  });

  it("shows a picture with alt text, and releases its address on close", async () => {
    const file = vi.spyOn(api, "getReceiptFile").mockResolvedValue(new Blob(["x"]));
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:one");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    section();
    fireEvent.click(await screen.findByRole("button", { name: "View till.jpg" }));
    const image = await screen.findByRole<HTMLImageElement>("img", { name: "Receipt till.jpg" });
    expect(file).toHaveBeenCalledWith("r1");
    expect(create).toHaveBeenCalled();
    expect(image.getAttribute("src")).toBe("blob:one");
    fireEvent.click(within(screen.getByRole("dialog", { name: "till.jpg" })).getByRole("button", { name: "Close" }));
    expect(revoke).toHaveBeenCalledWith("blob:one");
  });

  it("downloads a PDF", async () => {
    vi.spyOn(api, "getReceiptFile").mockResolvedValue(new Blob(["x"]));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:two");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    section();
    fireEvent.click(await screen.findByRole("button", { name: "View slip.pdf" }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe("slip.pdf");
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:two"), { timeout: 2000 });
  });

  it("deletes after naming the file, then moves focus to Add receipt", async () => {
    const remove = vi.spyOn(api, "deleteReceipt").mockResolvedValue(undefined);
    const count = section();
    fireEvent.click(await screen.findByRole("button", { name: "Delete receipt till.jpg" }));
    expect(remove).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Delete till.jpg?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete receipt" }));
    await waitFor(() => expect(screen.queryByText("till.jpg")).toBeNull());
    expect(remove).toHaveBeenCalledWith("r1");
    expect(count).toHaveBeenLastCalledWith("txn-1", 1);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add receipt" }));
  });

  it("shows the server's refusal when the year is closed", async () => {
    vi.spyOn(api, "deleteReceipt").mockRejectedValue(new ApiError("2025 is closed.", 409, "period_closed"));
    section();
    fireEvent.click(await screen.findByRole("button", { name: "Delete receipt till.jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete receipt" }));
    expect((await screen.findByRole("alert")).textContent).toContain("2025 is closed.");
    expect(screen.getByText("till.jpg")).toBeDefined();
  });
});

describe("receipts in the transaction dialog", () => {
  const txn = {
    id: "txn-1",
    account_id: "acc-1",
    transaction_date: "2026-03-10T00:00:00Z",
    raw_payee: "Metro",
    amount: -50,
    currency: "CAD",
    status: "CLEARED",
    receipt_count: 2,
    splits: [],
  } as unknown as Transaction;
  const account = { id: "acc-1", name: "Chequing", type: "CHECKING", currency: "CAD", is_active: false } as Account;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    navigate("ledger");
    mockViewport("desktop");
    vi.spyOn(api, "getTags").mockResolvedValue([]);
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: [txn], total: 1, page: 1, page_size: 50 });
  });

  it("keeps the row's count and unsaved edits, on a closed account too", async () => {
    vi.spyOn(api, "uploadReceipt").mockResolvedValue(receipt("r3", "new.jpg"));
    render(<LedgerWorkspace accounts={[]} closedAccounts={[account]} categories={[]} onDataModified={vi.fn()} />);
    await screen.findByText("Metro");
    fireEvent.click(screen.getByRole("button", { name: "Edit Metro" }));
    const notes = screen.getByLabelText<HTMLInputElement>("Notes (optional)");
    fireEvent.change(notes, { target: { value: "unsaved" } });
    await screen.findByText("till.jpg");
    expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Tags" }).readOnly).toBe(false);
    choose(fileOf("new.jpg", "image/jpeg"));
    await screen.findByRole("img", { name: "3 receipts" });
    expect(notes.value).toBe("unsaved");
  });

  it("says a new transaction needs saving first", async () => {
    render(<LedgerWorkspace accounts={[{ ...account, is_active: true }]} categories={[]} onDataModified={vi.fn()} />);
    await screen.findByText("Metro");
    fireEvent.click(screen.getByRole("button", { name: "Add transaction" }));
    expect(screen.getByText("You can add receipts once the transaction is saved.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Add receipt" })).toBeNull();
  });
});
