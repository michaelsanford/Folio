import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { ApiError } from "../../services/api";
import { IngestionWorkspace } from "./IngestionWorkspace";
import { api } from "../../services/api";
import type { Account, Category, IngestionPreviewResponse } from "../../types";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  api: {
    uploadStatementPreview: vi.fn(),
    commitIngestionBatch: vi.fn(),
  },
}));

const mockCategories: Category[] = [
  {
    id: "cat-groceries",
    name: "Groceries",
    slug: "groceries",
    color: "green",
    icon: "shopping-cart",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "cat-restaurants",
    name: "Restaurants",
    slug: "restaurants",
    color: "olive",
    icon: "utensils",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 2,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "cat-health",
    name: "Health & Medical",
    slug: "health-medical",
    color: "teal",
    icon: "heart-pulse",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 3,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockMultiAccountPreview: IngestionPreviewResponse = {
  file_id: "file-123",
  filename: "rbc_multi.csv",
  file_type: "CSV",
  account_id: null,
  is_multi_account: true,
  total_parsed: 2,
  duplicates_count: 0,
  new_count: 2,
  detected_accounts: [
    {
      source_account_key: "acct_chq",
      suggested_name: "RBC Chequing (*1234)",
      suggested_type: "CHECKING",
      institution: "Royal Bank of Canada (RBC)",
      account_number_mask: "*1234",
      currency: "CAD",
      raw_account_type: "Chequing",
      matched_account_id: null,
      matched_account_name: null,
      transaction_count: 1,
      new_count: 1,
      duplicates_count: 0,
    },
    {
      source_account_key: "acct_visa",
      suggested_name: "RBC Visa (*5678)",
      suggested_type: "CREDIT_CARD",
      institution: "Royal Bank of Canada (RBC)",
      account_number_mask: "*5678",
      currency: "CAD",
      raw_account_type: "Visa",
      matched_account_id: null,
      matched_account_name: null,
      transaction_count: 1,
      new_count: 1,
      duplicates_count: 0,
    },
  ],
  items: [
    {
      transaction_date: "2026-07-28",
      raw_payee: "MISC PAYMENT",
      normalized_payee: "Misc Payment",
      amount: -450.0,
      currency: "CAD",
      is_duplicate: false,
      import_hash: "h1",
      notes: "RBC CREDIT CARD",
      source_account_key: "acct_chq",
      account_label: "RBC Chequing (*1234)",
      potential_transfer_account_name: "RBC Visa (*5678)",
      confidence_score: 0.5,
    },
    {
      transaction_date: "2026-07-28",
      raw_payee: "PAYMENT THANK YOU",
      normalized_payee: "Payment Thank You",
      amount: 450.0,
      currency: "CAD",
      is_duplicate: false,
      import_hash: "h2",
      notes: null,
      source_account_key: "acct_visa",
      account_label: "RBC Visa (*5678)",
      potential_transfer_account_name: "RBC Chequing (*1234)",
      confidence_score: 0.5,
    },
  ],
};

describe("IngestionWorkspace Auto-Account Creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads a multi-account CSV in an empty workspace, allows editing detected accounts, and commits", async () => {
    const mockedPreview = vi.mocked(api.uploadStatementPreview);
    const mockedCommit = vi.mocked(api.commitIngestionBatch);
    mockedPreview.mockResolvedValue(mockMultiAccountPreview);
    mockedCommit.mockResolvedValue({
      committed_count: 2,
      account_id: "new-acc-1",
      new_account_balance: -450,
      accounts_created_count: 2,
      accounts: [
        {
          account_id: "new-acc-1",
          account_name: "Primary RBC Chequing",
          account_type: "CHECKING",
          created: true,
          committed_count: 1,
          new_account_balance: -450,
        },
        {
          account_id: "new-acc-2",
          account_name: "RBC Visa (*5678)",
          account_type: "CREDIT_CARD",
          created: true,
          committed_count: 1,
          new_account_balance: 450,
        },
      ],
      transfers_linked_count: 1,
    });

    const onCommitSuccess = vi.fn();
    const { container } = render(
      <IngestionWorkspace
        accounts={[]}
        categories={mockCategories}
        onCommitSuccess={onCommitSuccess}
      />
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toBeTruthy();

    const csvFile = new File(["Account Type,Account Number\n"], "rbc_multi.csv", {
      type: "text/csv",
    });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(mockedPreview).toHaveBeenCalledWith(null, csvFile, expect.any(AbortSignal));
    });

    // Review UI shows both detected accounts and Description 2 notes
    expect(screen.getByText("Accounts in this statement")).toBeDefined();
    expect(screen.getAllByText(/RBC CREDIT CARD/).length).toBeGreaterThan(0);

    // Desktop review uses a flex layout without overflow-x-auto or truncated account masks
    const desktopReview = container.querySelector('[data-testid="ingestion-desktop-review"]');
    expect(desktopReview).toBeTruthy();
    expect(desktopReview?.className).not.toContain("overflow-x-auto");
    const accountCells = screen.getAllByText("RBC Chequing (*1234)");
    expect(accountCells.length).toBeGreaterThan(0);
    accountCells.forEach((el) => {
      expect(el.className).not.toContain("truncate");
    });

    // Rename the first detected account before importing
    const chequingNameInput = screen.getByLabelText(
      "Account name for RBC Chequing (*1234)"
    ) as HTMLInputElement;
    fireEvent.change(chequingNameInput, { target: { value: "Primary RBC Chequing" } });

    const importBtn = screen.getByRole("button", { name: /Import 2/i });
    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(mockedCommit).toHaveBeenCalledTimes(1);
    });

    expect(mockedCommit).toHaveBeenCalledWith(
      expect.objectContaining({
        statement_file_id: "file-123",
        auto_detect_transfers: true,
        accounts: expect.arrayContaining([
          expect.objectContaining({
            source_account_key: "acct_chq",
            name: "Primary RBC Chequing",
            type: "CHECKING",
          }),
          expect.objectContaining({
            source_account_key: "acct_visa",
            name: "RBC Visa (*5678)",
            type: "CREDIT_CARD",
          }),
        ]),
      })
    );

    await waitFor(() => {
      expect(onCommitSuccess).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByText(/Imported 2 transactions across 2 accounts \(2 created\) · 1 transfer paired/i)
    ).toBeDefined();
  });

  it("allows mapping a detected account onto an existing account", async () => {
    const existingAccounts: Account[] = [
      {
        id: "existing-visa-id",
        name: "My Existing Visa",
        type: "CREDIT_CARD",
        institution: "Royal Bank of Canada (RBC)",
        account_number_mask: "*5678",
        currency: "CAD",
        current_balance: 0,
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    const mockedPreview = vi.mocked(api.uploadStatementPreview);
    const mockedCommit = vi.mocked(api.commitIngestionBatch);
    mockedPreview.mockResolvedValue(mockMultiAccountPreview);
    mockedCommit.mockResolvedValue({
      committed_count: 2,
      account_id: "new-acc-1",
      new_account_balance: -450,
      accounts_created_count: 1,
      accounts: [],
      transfers_linked_count: 1,
    });

    const { container } = render(
      <IngestionWorkspace
        accounts={existingAccounts}
        categories={mockCategories}
        onCommitSuccess={vi.fn()}
      />
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const csvFile = new File(["a"], "rbc_multi.csv", { type: "text/csv" });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(screen.getByText("Accounts in this statement")).toBeDefined();
    });

    const destSelect = document.getElementById("target-acct_visa") as HTMLSelectElement;
    fireEvent.change(destSelect, { target: { value: "existing-visa-id" } });

    fireEvent.click(screen.getByRole("button", { name: /Import 2/i }));

    await waitFor(() => {
      expect(mockedCommit).toHaveBeenCalledWith(
        expect.objectContaining({
          accounts: expect.arrayContaining([
            expect.objectContaining({
              source_account_key: "acct_visa",
              existing_account_id: "existing-visa-id",
            }),
          ]),
        })
      );
    });
  });

  it("propagates a manual category change to identical uncategorized rows without clobbering generic payees or categorized rows", async () => {
    const propagationPreview: IngestionPreviewResponse = {
      file_id: "file-prop",
      filename: "propagation.csv",
      file_type: "CSV",
      account_id: "acc-1",
      is_multi_account: false,
      total_parsed: 5,
      duplicates_count: 0,
      new_count: 5,
      detected_accounts: [],
      items: [
        {
          transaction_date: "2026-07-01",
          raw_payee: "LOCAL BAKERY",
          normalized_payee: "Local Bakery",
          amount: -12.5,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "b1",
          notes: null,
          confidence_score: 0.5,
        },
        {
          transaction_date: "2026-07-02",
          raw_payee: "LOCAL BAKERY",
          normalized_payee: "Local Bakery",
          amount: -8.75,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "b2",
          notes: null,
          confidence_score: 0.5,
        },
        {
          transaction_date: "2026-07-03",
          raw_payee: "LOCAL BAKERY",
          normalized_payee: "Local Bakery",
          amount: -14.0,
          currency: "CAD",
          suggested_category_id: "cat-groceries",
          suggested_category_name: "Groceries",
          is_duplicate: false,
          import_hash: "b3",
          notes: null,
          confidence_score: 1.0,
        },
        {
          transaction_date: "2026-07-04",
          raw_payee: "MISC PAYMENT",
          normalized_payee: "Misc Payment",
          amount: -50.0,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "m1",
          notes: "GYM A",
          confidence_score: 0.5,
        },
        {
          transaction_date: "2026-07-05",
          raw_payee: "MISC PAYMENT",
          normalized_payee: "Misc Payment",
          amount: -75.0,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "m2",
          notes: "GYM B",
          confidence_score: 0.5,
        },
      ],
    };

    const mockedPreview = vi.mocked(api.uploadStatementPreview);
    mockedPreview.mockResolvedValue(propagationPreview);

    const existingAccounts: Account[] = [
      {
        id: "acc-1",
        name: "Checking",
        type: "CHECKING",
        currency: "CAD",
        current_balance: 1000,
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    const { container } = render(
      <IngestionWorkspace
        accounts={existingAccounts}
        categories={mockCategories}
        onCommitSuccess={vi.fn()}
      />
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    const csvFile = new File(["a"], "propagation.csv", { type: "text/csv" });
    fireEvent.change(fileInput, { target: { files: [csvFile] } });

    await waitFor(() => {
      expect(screen.getAllByText("LOCAL BAKERY").length).toBeGreaterThan(0);
    });

    const desktopReview = container.querySelector(
      '[data-testid="ingestion-desktop-review"]'
    ) as HTMLElement;
    const pickers = within(desktopReview).getAllByRole("button", { name: /^Category for / });
    expect(pickers).toHaveLength(5);
    expect(pickers[0].getAttribute("aria-label")).toMatch(/^Category for Local Bakery on /);
    expect(pickers[0].textContent).toBe("Uncategorized");

    // Assign Restaurants to the first uncategorized LOCAL BAKERY row -> propagates to 2nd uncategorized row, leaves 3rd categorized row intact
    fireEvent.click(pickers[0]);
    fireEvent.click(within(desktopReview).getByRole("option", { name: "Restaurants" }));

    expect(pickers[0].textContent).toBe("Restaurants");
    expect(pickers[1].textContent).toBe("Restaurants");
    expect(pickers[2].textContent).toBe("Groceries");
    expect(screen.getByText("Applied to 2 matching rows")).toBeDefined();

    // Assign Health & Medical to MISC PAYMENT (GYM A) -> must NOT propagate to MISC PAYMENT (GYM B)
    fireEvent.keyDown(pickers[3], { key: "ArrowDown" });
    fireEvent.click(within(desktopReview).getByRole("option", { name: "Health & Medical" }));
    expect(pickers[3].textContent).toBe("Health & Medical");
    expect(pickers[4].textContent).toBe("Uncategorized");
  });

  it("resolves category by suggested_category_name when suggested_category_id does not match loaded categories", async () => {
    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce({
      file_id: "file-stale-id",
      filename: "stale_ids.csv",
      file_type: "CSV",
      account_id: "acc-1",
      is_multi_account: false,
      total_parsed: 1,
      duplicates_count: 0,
      new_count: 1,
      detected_accounts: [],
      items: [
        {
          transaction_date: "2026-08-01",
          raw_payee: "METRO #42",
          normalized_payee: "Metro",
          amount: -64.15,
          currency: "CAD",
          suggested_category_id: "foreign-container-uuid",
          suggested_category_name: "Groceries",
          is_duplicate: false,
          import_hash: "h-stale-cat",
          confidence_score: 1.0,
        },
      ],
    });
    vi.mocked(api.commitIngestionBatch).mockResolvedValueOnce({
      committed_count: 1,
      account_id: "acc-1",
      new_account_balance: 935.85,
      accounts_created_count: 0,
      accounts: [],
      transfers_linked_count: 0,
    });

    const existingAccounts: Account[] = [
      {
        id: "acc-1",
        name: "Checking",
        type: "CHECKING",
        currency: "CAD",
        current_balance: 1000,
        is_active: true,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    const { container } = render(
      <IngestionWorkspace
        accounts={existingAccounts}
        categories={mockCategories}
        onCommitSuccess={vi.fn()}
      />
    );

    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["x"], "stale_ids.csv", { type: "text/csv" })] },
    });

    await waitFor(() => {
      expect(screen.getAllByText("Metro").length).toBeGreaterThan(0);
    });

    const desktopReview = container.querySelector(
      '[data-testid="ingestion-desktop-review"]'
    ) as HTMLElement;
    const picker = within(desktopReview).getByRole("button", { name: /^Category for Metro on / });
    expect(picker.textContent).toBe("Groceries");

    fireEvent.click(screen.getByRole("button", { name: /Import 1/i }));

    await waitFor(() => {
      expect(api.commitIngestionBatch).toHaveBeenCalledTimes(1);
    });

    const payload = vi.mocked(api.commitIngestionBatch).mock.calls[0][0];
    expect(payload.items[0].category_id).toBe("cat-groceries");
    expect(payload.items[0].category_name).toBe("Groceries");
  });
});

describe("IngestionWorkspace upload size limit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const bigFile = (megabytes: number, name = "big.pdf") => {
    const file = new File(["x"], name, { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: megabytes * 1024 * 1024 });
    return file;
  };

  it("shows the server's limit in the help text", () => {
    render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} maxUploadMb={5} />
    );
    expect(screen.getByText("Up to 5 MB per file")).toBeDefined();
  });

  it("defaults the limit to 25 MB when the server did not report one", () => {
    render(<IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />);
    expect(screen.getByText("Up to 25 MB per file")).toBeDefined();
  });

  it("rejects an oversized file before uploading it", async () => {
    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} maxUploadMb={5} />
    );
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [bigFile(6)] } });

    await waitFor(() => {
      expect(screen.getByText(/big\.pdf is 6\.0 MB, which is over the 5 MB upload limit/)).toBeDefined();
    });
    expect(api.uploadStatementPreview).not.toHaveBeenCalled();
  });

  it("explains a 413 from the server in terms of the limit", async () => {
    vi.mocked(api.uploadStatementPreview).mockRejectedValue(
      Object.assign(new Error("Request Entity Too Large"), { status: 413 })
    );
    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} maxUploadMb={5} />
    );
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, { target: { files: [bigFile(4, "edge.pdf")] } });

    await waitFor(() => {
      expect(screen.getByText(/edge\.pdf is over the 5 MB upload limit/)).toBeDefined();
    });
    expect(api.uploadStatementPreview).toHaveBeenCalledTimes(1);
  });
});

describe("IngestionWorkspace unreadable rows", () => {
  it("lists rows the server skipped instead of hiding them", async () => {
    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce({
      filename: "march.csv",
      file_type: "CSV",
      total_parsed: 0,
      duplicates_count: 0,
      new_count: 0,
      items: [],
      row_errors: [
        { row_number: 7, field: "date", value: "31/02/2026", message: "Date could not be read" },
      ],
    });
    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />
    );
    const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(["a,b"], "march.csv", { type: "text/csv" })] },
    });

    await waitFor(() => {
      expect(screen.getByText(/1 row skipped because it couldn't be read/)).toBeDefined();
    });
    expect(screen.getByText("Date could not be read")).toBeDefined();
  });
});

describe("IngestionWorkspace import flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  const csv = () => new File(["x"], "rbc_multi.csv", { type: "text/csv" });
  const renderIt = () =>
    render(<IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />);
  const upload = async () => {
    vi.mocked(api.uploadStatementPreview).mockResolvedValue(mockMultiAccountPreview);
    fireEvent.change(screen.getByLabelText(/Drop statements here/), { target: { files: [csv()] } });
    await screen.findByText("rbc_multi.csv");
  };

  it("has a heading, sets the page title and restores it", () => {
    document.title = "Before";
    const { unmount } = renderIt();
    expect(screen.getByRole("heading", { level: 1 })).toBeDefined();
    expect(document.title).toBe("Import · Folio");
    unmount();
    expect(document.title).toBe("Before");
  });

  it("offers a labelled file input that starts the upload", async () => {
    renderIt();
    const input = screen.getByLabelText(/Drop statements here/) as HTMLInputElement;
    expect(input.type).toBe("file");
    expect(input.multiple).toBe(true);
    expect(input.className).toContain("sr-only");
    await upload();
    expect(api.uploadStatementPreview).toHaveBeenCalledTimes(1);
  });

  it("says Choose statements on a touch screen", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: query.includes("pointer: coarse"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
    );
    renderIt();
    expect(screen.getByLabelText("Choose statements")).toBeDefined();
    expect(screen.queryByText(/Drop statements here/)).toBeNull();
  });

  it("shows a plain alert when the upload fails", async () => {
    vi.mocked(api.uploadStatementPreview).mockRejectedValue(new ApiError("That file isn't a statement.", 400));
    renderIt();
    fireEvent.change(screen.getByLabelText(/Drop statements here/), { target: { files: [csv()] } });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't read the statement. That file isn't a statement.");
    expect(alert.textContent).not.toMatch(/Ingestion failed/);
  });

  it("cancels an untouched review without asking", async () => {
    renderIt();
    await upload();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Discard your changes to this import?")).toBeNull();
    expect(screen.queryByText("rbc_multi.csv")).toBeNull();
  });

  it("asks before discarding an edited review", async () => {
    renderIt();
    await upload();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include all transactions" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Discard your changes to this import?")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("Discard your changes to this import?")).toBeNull();
    expect(screen.getByText("rbc_multi.csv")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByText("rbc_multi.csv")).toBeNull();
  });

  it("disables the import button while importing", async () => {
    vi.mocked(api.commitIngestionBatch).mockReturnValue(new Promise(() => {}));
    renderIt();
    await upload();
    fireEvent.click(screen.getByRole("button", { name: /^Import \d/ }));
    const busy = await screen.findByRole("button", { name: /Importing…/ });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("IngestionWorkspace multi-file, possible duplicates, pagination and chunked commit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads multiple files, keeps working when one fails, and shows a file summary", async () => {
    vi.mocked(api.uploadStatementPreview)
      .mockResolvedValueOnce({
        file_id: "f-1",
        filename: "jan.pdf",
        file_type: "PDF",
        total_parsed: 1,
        duplicates_count: 0,
        new_count: 1,
        detected_accounts: [
          {
            source_account_key: "acct_v1",
            suggested_name: "RBC Visa (*1880)",
            suggested_type: "CREDIT_CARD",
            account_number_mask: "*1880",
            currency: "CAD",
            transaction_count: 1,
            new_count: 1,
            duplicates_count: 0,
          },
        ],
        items: [
          {
            transaction_date: "2026-01-10",
            raw_payee: "CAFE A",
            normalized_payee: "Cafe A",
            amount: -5.0,
            currency: "CAD",
            is_duplicate: false,
            import_hash: "h-1",
            source_account_key: "acct_v1",
            confidence_score: 0.9,
          },
        ],
      })
      .mockRejectedValueOnce(new ApiError("Corrupt PDF", 400))
      .mockResolvedValueOnce({
        file_id: "f-2",
        filename: "feb.pdf",
        file_type: "PDF",
        total_parsed: 1,
        duplicates_count: 0,
        new_count: 1,
        detected_accounts: [
          {
            source_account_key: "acct_v2",
            suggested_name: "RBC Visa (*1880)",
            suggested_type: "CREDIT_CARD",
            account_number_mask: "*1880",
            currency: "CAD",
            transaction_count: 1,
            new_count: 1,
            duplicates_count: 0,
          },
        ],
        items: [
          {
            transaction_date: "2026-02-10",
            raw_payee: "CAFE B",
            normalized_payee: "Cafe B",
            amount: -7.5,
            currency: "CAD",
            is_duplicate: false,
            import_hash: "h-2",
            source_account_key: "acct_v2",
            confidence_score: 0.9,
          },
        ],
      });

    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [
          new File(["a"], "jan.pdf", { type: "application/pdf" }),
          new File(["b"], "bad.pdf", { type: "application/pdf" }),
          new File(["c"], "feb.pdf", { type: "application/pdf" }),
        ],
      },
    });

    await screen.findByText(/3 files · 2 with activity · 1 failed/);
    expect(screen.getByRole("button", { name: /Import 2/ })).toBeDefined();
    expect(screen.getByText(/bad\.pdf/)).toBeDefined();
    expect(screen.getByText("Corrupt PDF")).toBeDefined();
  });

  it("deselects possible duplicates by default and allows filtering them", async () => {
    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce({
      file_id: "f-dup",
      filename: "overlap.pdf",
      file_type: "PDF",
      total_parsed: 2,
      duplicates_count: 0,
      possible_duplicates_count: 1,
      new_count: 2,
      detected_accounts: [],
      items: [
        {
          transaction_date: "2026-11-10",
          raw_payee: "AMAZON WWW.AMAZON.CA",
          normalized_payee: "Amazon",
          amount: -45.8,
          currency: "CAD",
          is_duplicate: false,
          is_possible_duplicate: true,
          possible_duplicate_payee: "Amazon",
          import_hash: "h-poss",
          confidence_score: 0.9,
        },
        {
          transaction_date: "2026-11-11",
          raw_payee: "GROCERY",
          normalized_payee: "Grocery",
          amount: -20.0,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "h-new",
          confidence_score: 0.9,
        },
      ],
    });

    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["x"], "overlap.pdf", { type: "application/pdf" })] },
    });

    await screen.findByText("overlap.pdf");
    expect(screen.getByRole("button", { name: /Import 1/ })).toBeDefined();
    expect(screen.getAllByText("Possible duplicate").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /Possible duplicates \(1\)/ }));
    const desktopReview = container.querySelector('[data-testid="ingestion-desktop-review"]') as HTMLElement;
    expect(within(desktopReview).getByText("Amazon")).toBeDefined();
    expect(within(desktopReview).queryByText("Grocery")).toBeNull();
  });

  it("paginates previews above 100 rows and commits >500 items in chunks reusing created account IDs", async () => {
    const items = Array.from({ length: 550 }, (_, i) => ({
      transaction_date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      raw_payee: `MERCHANT ${i}`,
      normalized_payee: `Merchant ${i}`,
      amount: -(i + 1),
      currency: "CAD",
      is_duplicate: false,
      import_hash: `h-${i}`,
      source_account_key: "acct_big",
      confidence_score: 0.8,
    }));

    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce({
      file_id: "f-big",
      filename: "big.pdf",
      file_type: "PDF",
      total_parsed: 550,
      duplicates_count: 0,
      new_count: 550,
      detected_accounts: [
        {
          source_account_key: "acct_big",
          suggested_name: "RBC Chequing (*8908)",
          suggested_type: "CHECKING",
          account_number_mask: "*8908",
          currency: "CAD",
          transaction_count: 550,
          new_count: 550,
          duplicates_count: 0,
        },
      ],
      items,
    });

    vi.mocked(api.commitIngestionBatch)
      .mockResolvedValueOnce({
        committed_count: 500,
        account_id: "created-8908",
        new_account_balance: -125250,
        accounts_created_count: 1,
        accounts: [
          {
            account_id: "created-8908",
            account_name: "RBC Chequing (*8908)",
            account_type: "CHECKING",
            created: true,
            committed_count: 500,
            new_account_balance: -125250,
            source_account_key: "acct_big",
          },
        ],
        transfers_linked_count: 2,
      })
      .mockResolvedValueOnce({
        committed_count: 50,
        account_id: "created-8908",
        new_account_balance: -151525,
        accounts_created_count: 0,
        accounts: [
          {
            account_id: "created-8908",
            account_name: "RBC Chequing (*8908)",
            account_type: "CHECKING",
            created: false,
            committed_count: 50,
            new_account_balance: -151525,
            source_account_key: "acct_big",
          },
        ],
        transfers_linked_count: 1,
      });

    const onCommitSuccess = vi.fn();
    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={onCommitSuccess} />
    );
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File(["x"], "big.pdf", { type: "application/pdf" })] },
    });

    await screen.findByText("Showing 1–100 of 550");
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    await screen.findByText("Showing 101–200 of 550");

    fireEvent.click(screen.getByRole("button", { name: /Import 550/ }));

    await waitFor(() => {
      expect(api.commitIngestionBatch).toHaveBeenCalledTimes(2);
    });
    const firstCall = vi.mocked(api.commitIngestionBatch).mock.calls[0][0];
    const secondCall = vi.mocked(api.commitIngestionBatch).mock.calls[1][0];
    expect(firstCall.items).toHaveLength(500);
    expect(secondCall.items).toHaveLength(50);
    expect(secondCall.accounts?.[0]?.existing_account_id).toBe("created-8908");
    await waitFor(() => {
      expect(onCommitSuccess).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/Imported 550 transactions.*3 transfers paired/)).toBeDefined();
  });
});

describe("IngestionWorkspace retries and added files", () => {
  beforeEach(() => vi.resetAllMocks());

  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  const file = (count: number, prefix: string, date = "2026-01-05"): IngestionPreviewResponse => ({
    file_id: null,
    filename: `${prefix}.csv`,
    file_type: "CSV",
    total_parsed: count,
    duplicates_count: 0,
    new_count: count,
    detected_accounts: [
      {
        source_account_key: "acct", suggested_name: "Example Chequing", suggested_type: "CHECKING",
        account_number_mask: "*8908", currency: "CAD", transaction_count: count, new_count: count, duplicates_count: 0,
      },
    ],
    items: Array.from({ length: count }, (_, i) => ({
      transaction_date: date, raw_payee: `${prefix} ${i}`, normalized_payee: `${prefix} ${i}`, amount: -(i + 1),
      currency: "CAD", is_duplicate: false, import_hash: `${prefix}-${i}`, duplicate_ordinal: i % 2,
      source_account_key: "acct", confidence_score: 0.8,
    })),
  });

  const committed = (count: number, created: boolean, extra = {}) => ({
    committed_count: count, account_id: "new-id", new_account_balance: 0, accounts_created_count: created ? 1 : 0,
    accounts: [
      {
        account_id: "new-id", account_name: "Example Chequing", account_type: "CHECKING" as const, created,
        committed_count: count, new_account_balance: 0, source_account_key: "acct",
      },
    ],
    transfers_linked_count: 0,
    ...extra,
  });

  const open = (preview: IngestionPreviewResponse) => {
    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce(preview);
    const { container } = render(
      <IngestionWorkspace accounts={[]} categories={mockCategories} onCommitSuccess={vi.fn()} />
    );
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [new File(["x"], preview.filename)] },
    });
    return container;
  };

  it("retries into the account the first part created, and reports repeats", async () => {
    open(file(501, "SHOP"));
    vi.mocked(api.commitIngestionBatch)
      .mockResolvedValueOnce(committed(500, true))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(committed(0, false, { skipped_duplicate_count: 500 }))
      .mockResolvedValueOnce(committed(1, false));

    fireEvent.click(await screen.findByRole("button", { name: /Import 501/ }));
    await screen.findByText(/Saved 500 transactions before stopping/);
    fireEvent.click(screen.getByRole("button", { name: /Import 501/ }));
    await screen.findByText(/Imported 1 transactions.*500 skipped \(already imported\)/);

    const calls = vi.mocked(api.commitIngestionBatch).mock.calls.map(([req]) => req);
    expect(calls[0].accounts?.[0].client_account_id).toMatch(UUID);
    expect(calls[2].accounts?.[0].existing_account_id).toBe("new-id");
    expect(calls[0].items.slice(0, 2).map((it) => it.duplicate_ordinal)).toEqual([0, 1]);
  });

  it("sends the same account id again when the answer was lost", async () => {
    open(file(1, "SHOP"));
    vi.mocked(api.commitIngestionBatch)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(committed(1, false));

    fireEvent.click(await screen.findByRole("button", { name: /Import 1/ }));
    await screen.findByText(/Couldn't import the transactions/);
    fireEvent.click(screen.getByRole("button", { name: /Import 1/ }));
    await screen.findByText(/Imported 1 transactions/);

    const [first, second] = vi.mocked(api.commitIngestionBatch).mock.calls.map(([req]) => req.accounts?.[0]);
    expect(first?.client_account_id).toMatch(UUID);
    expect(second?.client_account_id).toBe(first?.client_account_id);
  });

  it("keeps deselected rows and chosen accounts when files are added", async () => {
    const container = open(file(2, "FIRST"));
    await screen.findByRole("button", { name: /Import 2/ });
    fireEvent.change(screen.getByLabelText("Account name for Example Chequing"), { target: { value: "My account" } });
    fireEvent.click(screen.getAllByRole("checkbox", { name: /FIRST 0/ })[0]);
    await screen.findByRole("button", { name: /Import 1/ });

    // Newer rows sort above the ones already reviewed.
    vi.mocked(api.uploadStatementPreview).mockResolvedValueOnce(file(2, "SECOND", "2026-02-05"));
    const inputs = container.querySelectorAll('input[type="file"]');
    fireEvent.change(inputs[inputs.length - 1], { target: { files: [new File(["x"], "second.csv")] } });
    vi.mocked(api.commitIngestionBatch).mockResolvedValue(committed(3, true));
    fireEvent.click(await screen.findByRole("button", { name: /Import 3/ }));
    await waitFor(() => expect(api.commitIngestionBatch).toHaveBeenCalled());
    const [req] = vi.mocked(api.commitIngestionBatch).mock.calls[0];
    expect(req.items.map((it) => it.raw_payee)).toEqual(["SECOND 0", "SECOND 1", "FIRST 1"]);
    expect(req.accounts?.[0].name).toBe("My account");
  });
});
