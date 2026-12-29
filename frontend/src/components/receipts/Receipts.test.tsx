import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace } from "../ledger/LedgerWorkspace";
import { ReceiptsSection } from "./ReceiptsSection";
import { prepareReceipt } from "./prepareReceipt";
import { api, ApiError } from "../../services/api";
import type { Account, Category, Receipt, Transaction } from "../../types";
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

const fileOf = (name: string, type: string, bytes = 10) => {
  const data = new Uint8Array(bytes);
  if (type === "application/pdf") data.set(new TextEncoder().encode("%PDF-"));
  return new File([data], name, { type });
};
const choose = (...files: File[]) =>
  fireEvent.change(screen.getByLabelText("Receipt files"), { target: { files } });
type SectionProps = Partial<React.ComponentProps<typeof ReceiptsSection>>;
const section = (props: SectionProps = {}) => {
  const count = vi.fn();
  const view = render(<ReceiptsSection transactionId="txn-1" maxUploadMb={1} onCountChange={count} {...props} />);
  return Object.assign(count, { unmount: view.unmount });
};
const read = (r: Receipt, cents: number | null, extra: Partial<Receipt> = {}): Receipt => ({
  ...r,
  read_status: "read",
  read_total_cents: cents,
  ...extra,
});
const statuses = () => screen.queryAllByRole("status").map((s) => s.textContent).filter(Boolean);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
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
  stubImaging([]);
  vi.spyOn(api, "getReceipts").mockResolvedValue([photo, slip]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("making a receipt fit", () => {
  it("sends a PDF within the limit as it is", async () => {
    const file = fileOf("a.pdf", "application/pdf", 100);
    expect(await prepareReceipt(file, 1)).toBe(file);
  });

  it("redraws even a small picture, upright, on white, so nothing hidden in it is sent", async () => {
    const { bitmap, drawn } = stubImaging([100]);
    const file = fileOf("IMG.PNG", "image/png", 50);
    const out = await prepareReceipt(file, 1);
    expect(out).not.toBe(file);
    expect(bitmap).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });
    expect(drawn).toEqual([2000]);
    expect([out.name, out.type, out.size]).toEqual(["IMG.jpg", "image/jpeg", 100]);
    expect(vi.mocked(HTMLCanvasElement.prototype.toBlob).mock.calls[0][2]).toBe(0.8);
  });

  it("never enlarges a small picture", async () => {
    const { bitmap, drawn } = stubImaging([100]);
    bitmap.mockResolvedValue({ width: 300, height: 900, close: vi.fn() });
    await prepareReceipt(fileOf("a.jpg", "image/jpeg"), 1);
    expect(drawn).toEqual([300]);
  });

  it("lowers quality, then size, only while over the limit", async () => {
    const { drawn } = stubImaging([2 * MB, 2 * MB, 2 * MB, 100]);
    await prepareReceipt(fileOf("a.jpg", "image/jpeg"), 1);
    expect(drawn).toEqual([2000, 1600]);
  });

  it("treats a photo named as a PDF as a photo", async () => {
    stubImaging([100]);
    const out = await prepareReceipt(new File(["\xff\xd8"], "x.pdf", { type: "application/pdf" }), 1);
    expect(out.type).toBe("image/jpeg");
  });

  it("refuses a picture the browser can't open", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("no")));
    await expect(prepareReceipt(fileOf("a.heic", ""), 1)).rejects.toThrow("so it wasn't added");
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
    expect(statuses().join()).toContain("Uploading 1 of 2: new.jpg");
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(statuses()).toEqual([]));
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

describe("reading receipts", () => {
  const readButton = (name: string) => screen.queryByRole("button", { name: `Make searchable: ${name}` });

  it("reads after an upload without holding up the next, then shows what it found", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue([]);
    vi.spyOn(api, "uploadReceipt")
      .mockResolvedValueOnce(receipt("r3", "a.jpg"))
      .mockResolvedValueOnce(receipt("r4", "b.jpg"));
    const first = deferred<Receipt>();
    const readIt = vi
      .spyOn(api, "readReceipt")
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(
        read(receipt("r4", "b.jpg"), null),
      );
    section({ readsPhotos: true });
    await screen.findByText("No receipts");
    choose(fileOf("a.jpg", "image/jpeg"), fileOf("b.jpg", "image/jpeg"));
    await screen.findByText("Searchable. No total found.");
    expect(statuses()).toContain("Reading…");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add receipt" }).disabled).toBe(false);
    first.resolve(
      read(receipt("r3", "a.jpg"), 8412, {
        read_date: "2026-12-03",
        read_gst_cents: 365,
        read_provincial_cents: 728,
        read_provincial_kind: "QST",
      }),
    );
    await screen.findByText("Total $84.12 · Dec 3, 2026 · GST $3.65 · QST $7.28");
    expect(readIt).toHaveBeenCalledTimes(2);
  });

  it("names the other taxes", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue([
      read(photo, 100, { read_hst_cents: 13 }),
      read(slip, 100, { read_provincial_cents: 7, read_provincial_kind: "PST", read_tax_cents: 12 }),
    ]);
    section({ readOnly: true });
    await screen.findByText("Total $1.00 · HST $0.13");
    screen.getByText("Total $1.00 · PST $0.07 · Tax $0.12");
  });

  it("doesn't re-read a duplicate that comes back read", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue([read(photo, 100)]);
    vi.spyOn(api, "uploadReceipt").mockResolvedValue(read(photo, 100));
    const readIt = vi.spyOn(api, "readReceipt");
    const count = section({ readsPhotos: true });
    await screen.findByText("Total $1.00");
    choose(fileOf("till.jpg", "image/jpeg"));
    await waitFor(() => expect(count).toHaveBeenCalled());
    expect(readIt).not.toHaveBeenCalled();
  });

  it("offers to make an unread receipt searchable, keeping focus on its row", async () => {
    vi.spyOn(api, "readReceipt").mockResolvedValue(read(photo, 100));
    section({ readsPhotos: true });
    await screen.findByText("till.jpg");
    const button = readButton("till.jpg")!;
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Total $1.00");
    expect(document.activeElement).toBe(screen.getAllByRole("listitem")[0]);
  });

  it("says when it couldn't read, apart from upload failures, and tries again", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue([{ ...photo, read_status: "failed" }, slip]);
    vi.spyOn(api, "readReceipt")
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue(read(photo, 100));
    section({ readsPhotos: true });
    await screen.findByText("Couldn't read this");
    fireEvent.click(readButton("slip.pdf")!);
    await screen.findByRole("button", { name: "Try again: slip.pdf" });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again: till.jpg" }));
    await screen.findByText("Total $1.00");
  });

  it("leaves pictures alone when they can't be read, but still reads PDFs", async () => {
    vi.spyOn(api, "uploadReceipt").mockResolvedValue(receipt("r3", "new.jpg"));
    const readIt = vi
      .spyOn(api, "readReceipt")
      .mockRejectedValue(new ApiError("Reading photos isn't turned on for this copy of Folio.", 409, "reading_off"));
    const count = section({ readsPhotos: false });
    await screen.findByText("till.jpg");
    expect(readButton("till.jpg")).toBeNull();
    choose(fileOf("new.jpg", "image/jpeg"));
    await waitFor(() => expect(count).toHaveBeenCalled());
    expect(readIt).not.toHaveBeenCalled();
    expect(readButton("new.jpg")).toBeNull();
    fireEvent.click(readButton("slip.pdf")!);
    await screen.findByText("Reading photos isn't turned on for this copy of Folio.");
    expect(screen.queryByRole("button", { name: /Try again|Make searchable/ })).toBeNull();
  });

  it("offers nothing to a viewer", async () => {
    vi.mocked(api.getReceipts).mockResolvedValue([{ ...photo, read_status: "failed" }, slip]);
    const get = vi.spyOn(api, "getReceiptSuggestion");
    section({ readOnly: true, readsPhotos: true, category: { categoryId: "", onUse: vi.fn() } });
    await screen.findByText("Couldn't read this");
    expect(screen.queryByRole("button", { name: /Try again|Make searchable/ })).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it.each(["answers", "fails"])("can be closed while a read is under way that then %s", async (outcome) => {
    const pending = deferred<Receipt>();
    vi.spyOn(api, "readReceipt").mockReturnValue(pending.promise);
    const errors = vi.spyOn(console, "error");
    const view = section({ readsPhotos: true });
    await screen.findByText("till.jpg");
    fireEvent.click(readButton("till.jpg")!);
    view.unmount();
    if (outcome === "answers") pending.resolve(read(photo, 100));
    else pending.reject(new ApiError("Gone.", 404));
    await pending.promise.catch(() => {});
    expect(errors).not.toHaveBeenCalled();
  });

  it("lets a receipt be deleted while it is read", async () => {
    const pending = deferred<Receipt>();
    vi.spyOn(api, "readReceipt").mockReturnValue(pending.promise);
    vi.spyOn(api, "deleteReceipt").mockResolvedValue(undefined);
    section({ readsPhotos: true });
    await screen.findByText("till.jpg");
    fireEvent.click(readButton("till.jpg")!);
    fireEvent.click(screen.getByRole("button", { name: "Delete receipt till.jpg" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete receipt" }));
    await waitFor(() => expect(screen.queryByText("till.jpg")).toBeNull());
    await act(async () => pending.resolve(read(photo, 100)));
    expect(screen.queryByText("till.jpg")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});

describe("receipt and transaction amounts", () => {
  const notice = /transaction is/;
  const shown = async (receipts: Receipt[]) => {
    vi.mocked(api.getReceipts).mockResolvedValue(receipts);
    section({ readOnly: true, amount: -48.12, currency: "CAD" });
    await screen.findByText(receipts[0].filename);
    return screen.queryByText(notice)?.textContent ?? null;
  };

  it("notes a difference, without raising an alert", async () => {
    expect(await shown([read(photo, 8412)])).toBe("Receipt says $84.12, transaction is $48.12");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names one total once when two photos show it, and each when they differ", async () => {
    expect(await shown([read(photo, 8412), read(slip, 8412)])).toBe("Receipt says $84.12, transaction is $48.12");
    cleanup();
    expect(await shown([read(photo, 1000), read(slip, 2000)])).toBe(
      "Receipts say $10.00 and $20.00, transaction is $48.12",
    );
  });

  it.each([
    ["one total matches", [read(photo, 4812), read(slip, 100)]],
    ["the totals add up", [read(photo, 4000), read(slip, 812)]],
    ["none was found", [read(photo, null)]],
    ["one has no total", [read(photo, 8412), read(slip, null)]],
    ["one is unread", [read(photo, 8412), slip]],
    ["one failed", [read(photo, 8412), { ...slip, read_status: "failed" as const }]],
  ])("says nothing when %s", async (_name, receipts) => {
    expect(await shown(receipts)).toBeNull();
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

  describe("category from a receipt", () => {
    const suggestion = { receipt_id: "r1", category_id: "cat-1", category_name: "Groceries" };
    const groceries = { id: "cat-1", name: "Groceries" } as Category;
    const open = async (row: Transaction = txn) => {
      vi.mocked(api.getTransactions).mockResolvedValue({ items: [row], total: 1, page: 1, page_size: 50 });
      vi.mocked(api.getReceipts).mockResolvedValue([read(photo, 5000)]);
      render(
        <LedgerWorkspace accounts={[{ ...account, is_active: true }]} categories={[groceries]} onDataModified={vi.fn()} />,
      );
      await screen.findByText("Metro");
      fireEvent.click(screen.getByRole("button", { name: "Edit Metro" }));
      await screen.findByText("till.jpg");
    };

    it("sets the category in the form, and leaves saving to the person", async () => {
      vi.spyOn(api, "getReceiptSuggestion").mockResolvedValue(suggestion);
      const update = vi.spyOn(api, "updateTransaction").mockResolvedValue(txn);
      await open();
      const use = await screen.findByRole("button", { name: "Use this category" });
      expect(statuses()).toContain("Groceries, from this receipt");
      fireEvent.click(use);
      expect(screen.queryByRole("button", { name: "Use this category" })).toBeNull();
      expect(document.activeElement?.textContent).toBe("Category set to Groceries. Save changes to keep it.");
      expect(update).not.toHaveBeenCalled();
      fireEvent.submit(screen.getByLabelText("Payee").closest("form")!);
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1].splits).toEqual([{ category_id: "cat-1", amount: -50 }]);
    });

    it("goes when dismissed", async () => {
      vi.spyOn(api, "getReceiptSuggestion").mockResolvedValue(suggestion);
      await open();
      fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
      expect(screen.queryByText("Groceries, from this receipt")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Receipts" }));
    });

    it.each([
      ["nothing is found", () => Promise.resolve(null)],
      ["the request fails", () => Promise.reject(new ApiError("No.", 404))],
    ])("shows nothing when %s", async (_name, answer) => {
      const get = vi.spyOn(api, "getReceiptSuggestion").mockImplementation(answer);
      await open();
      await waitFor(() => expect(get).toHaveBeenCalledWith("txn-1"));
      expect(screen.queryByRole("button", { name: "Use this category" })).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it.each([
      ["has a category", [{ category_id: "cat-1", amount: -50 }]],
      ["is split", [{ amount: -20 }, { amount: -30 }]],
    ])("isn't asked for when the transaction %s", async (_name, splits) => {
      const get = vi.spyOn(api, "getReceiptSuggestion").mockResolvedValue(suggestion);
      await open({ ...txn, splits } as Transaction);
      expect(get).not.toHaveBeenCalled();
    });
  });

  it("says a new transaction needs saving first", async () => {
    render(<LedgerWorkspace accounts={[{ ...account, is_active: true }]} categories={[]} onDataModified={vi.fn()} />);
    await screen.findByText("Metro");
    fireEvent.click(screen.getByRole("button", { name: "Add transaction" }));
    expect(screen.getByText("You can add receipts once the transaction is saved.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Add receipt" })).toBeNull();
  });
});
