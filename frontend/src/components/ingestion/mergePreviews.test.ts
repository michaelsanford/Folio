import { describe, it, expect } from "vitest";
import { mergePreviewResults } from "./mergePreviews";
import type { IngestionPreviewResponse } from "../../types";

function makePreview(overrides: Partial<IngestionPreviewResponse>): IngestionPreviewResponse {
  return {
    kind: "TRANSACTIONS",
    file_id: "file-1",
    filename: "stmt.pdf",
    file_type: "PDF",
    account_id: null,
    is_multi_account: false,
    detected_accounts: [],
    total_parsed: 0,
    duplicates_count: 0,
    possible_duplicates_count: 0,
    new_count: 0,
    items: [],
    row_errors: [],
    ...overrides,
  };
}

describe("mergePreviewResults", () => {
  it("consolidates brand-new accounts by (mask, type) across multiple files", () => {
    const res = mergePreviewResults([
      {
        filename: "visa_jan.pdf",
        ok: true,
        preview: makePreview({
          file_id: "f-jan",
          filename: "visa_jan.pdf",
          detected_accounts: [
            {
              source_account_key: "acct_a",
              suggested_name: "RBC Visa (*1880)",
              suggested_type: "CREDIT_CARD",
              account_number_mask: "*1880",
              currency: "CAD",
              transaction_count: 1,
              new_count: 1,
              duplicates_count: 0,
            },
          ],
          total_parsed: 1,
          new_count: 1,
          items: [
            {
              transaction_date: "2026-01-05",
              raw_payee: "COFFEE",
              normalized_payee: "Coffee",
              amount: -4.5,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-jan",
              source_account_key: "acct_a",
              confidence_score: 0.9,
            },
          ],
        }),
      },
      {
        filename: "visa_feb.pdf",
        ok: true,
        preview: makePreview({
          file_id: "f-feb",
          filename: "visa_feb.pdf",
          detected_accounts: [
            {
              source_account_key: "acct_b",
              suggested_name: "RBC Visa (*1880)",
              suggested_type: "CREDIT_CARD",
              account_number_mask: "*1880",
              currency: "CAD",
              transaction_count: 1,
              new_count: 1,
              duplicates_count: 0,
            },
          ],
          total_parsed: 1,
          new_count: 1,
          items: [
            {
              transaction_date: "2026-02-05",
              raw_payee: "BAKERY",
              normalized_payee: "Bakery",
              amount: -12.0,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-feb",
              source_account_key: "acct_b",
              confidence_score: 0.9,
            },
          ],
        }),
      },
    ]);

    expect(res.preview).not.toBeNull();
    expect(res.preview!.detected_accounts).toHaveLength(1);
    expect(res.preview!.detected_accounts![0].transaction_count).toBe(2);
    expect(res.preview!.items).toHaveLength(2);
    // Sorted descending by date
    expect(res.preview!.items[0].transaction_date).toBe("2026-02-05");
    expect(res.preview!.items[0].source_account_key).toBe("acct_a");
    expect(res.preview!.items[0].statement_file_id).toBe("f-feb");
    expect(res.preview!.items[1].statement_file_id).toBe("f-jan");
  });

  it("flags cross-file exact and possible duplicates and detects cross-file transfers", () => {
    const res = mergePreviewResults([
      {
        filename: "chq.csv",
        ok: true,
        preview: makePreview({
          file_id: "f-chq",
          filename: "chq.csv",
          file_type: "CSV",
          detected_accounts: [
            {
              source_account_key: "acct_chq",
              suggested_name: "RBC Chequing (*8908)",
              suggested_type: "CHECKING",
              account_number_mask: "*8908",
              currency: "CAD",
              transaction_count: 2,
              new_count: 2,
              duplicates_count: 0,
            },
          ],
          items: [
            {
              transaction_date: "2026-11-10",
              raw_payee: "AMAZON.COM.CA",
              normalized_payee: "Amazon",
              amount: -45.8,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-amz-csv",
              source_account_key: "acct_chq",
              confidence_score: 1,
            },
            {
              transaction_date: "2026-11-27",
              raw_payee: "MISC PAYMENT RBC",
              normalized_payee: "RBC Payment",
              amount: -500.0,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-pmt-out",
              source_account_key: "acct_chq",
              confidence_score: 1,
            },
          ],
        }),
      },
      {
        filename: "chq.pdf",
        ok: true,
        preview: makePreview({
          file_id: "f-pdf",
          filename: "chq.pdf",
          file_type: "PDF",
          detected_accounts: [
            {
              source_account_key: "acct_chq_pdf",
              suggested_name: "RBC Chequing (*8908)",
              suggested_type: "CHECKING",
              account_number_mask: "*8908",
              currency: "CAD",
              transaction_count: 2,
              new_count: 2,
              duplicates_count: 0,
            },
          ],
          items: [
            {
              transaction_date: "2026-11-10",
              raw_payee: "AMAZON.COM.CA",
              normalized_payee: "Amazon",
              amount: -45.8,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-amz-csv",
              source_account_key: "acct_chq_pdf",
              confidence_score: 1,
            },
            {
              transaction_date: "2026-11-10",
              raw_payee: "AMAZON WWW.AMAZON.CA",
              normalized_payee: "Amazon",
              amount: -45.8,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-amz-pdf-diff",
              source_account_key: "acct_chq_pdf",
              confidence_score: 1,
            },
          ],
        }),
      },
      {
        filename: "visa.pdf",
        ok: true,
        preview: makePreview({
          file_id: "f-visa",
          filename: "visa.pdf",
          file_type: "PDF",
          detected_accounts: [
            {
              source_account_key: "acct_visa",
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
              transaction_date: "2026-11-28",
              raw_payee: "AUTOMATIC PAYMENT",
              normalized_payee: "Automatic Payment",
              amount: 500.0,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h-pmt-in",
              source_account_key: "acct_visa",
              confidence_score: 1,
            },
          ],
        }),
      },
    ]);

    expect(res.preview!.file_type).toBe("CSV + PDF");
    expect(res.preview!.detected_accounts).toHaveLength(2);
    expect(res.preview!.duplicates_count).toBe(1);
    expect(res.preview!.possible_duplicates_count).toBe(1);

    const outPmt = res.preview!.items.find((it) => it.import_hash === "h-pmt-out");
    const inPmt = res.preview!.items.find((it) => it.import_hash === "h-pmt-in");
    expect(outPmt?.potential_transfer_account_name).toBe("RBC Visa (*1880)");
    expect(inPmt?.potential_transfer_account_name).toBe("RBC Chequing (*8908)");
  });

  it("marks a cross-file transfer only when the rows can be one", () => {
    const merge = (
      inType: "CREDIT_CARD" | "SAVINGS" | "MORTGAGE",
      pairing: "ANY" | "PAYMENT" | "LOAN",
      inCurrency = "CAD"
    ) => {
      const file = (key: string, type: "CHECKING" | typeof inType, amount: number, currency: string) => ({
        filename: `${key}.csv`,
        ok: true as const,
        preview: makePreview({
          detected_accounts: [
            {
              source_account_key: key, suggested_name: key, suggested_type: type, currency,
              transaction_count: 1, new_count: 1, duplicates_count: 0,
            },
          ],
          items: [
            {
              transaction_date: "2026-11-28", raw_payee: key, normalized_payee: key, amount, currency,
              is_duplicate: false, import_hash: key, source_account_key: key, confidence_score: 1,
              transfer_pairing: amount < 0 ? pairing : "ANY",
            },
          ],
        }),
      });
      const res = mergePreviewResults([file("out", "CHECKING", -50, "CAD"), file("in", inType, 50, inCurrency)]);
      return res.preview!.items.every((it) => Boolean(it.potential_transfer_account_name));
    };

    expect(merge("SAVINGS", "ANY")).toBe(true);
    expect(merge("SAVINGS", "ANY", "USD")).toBe(false);
    expect(merge("SAVINGS", "PAYMENT")).toBe(false);
    expect(merge("CREDIT_CARD", "PAYMENT")).toBe(true);
    expect(merge("CREDIT_CARD", "LOAN")).toBe(false);
    expect(merge("MORTGAGE", "LOAN")).toBe(true);
  });

  it("separates holdings previews and keeps per-file errors", () => {
    const res = mergePreviewResults([
      { filename: "broken.pdf", ok: false, error: "Bad PDF" },
      {
        filename: "holdings.csv",
        ok: true,
        preview: makePreview({
          kind: "HOLDINGS",
          filename: "holdings.csv",
          file_type: "CSV",
        }),
      },
      {
        filename: "ok.csv",
        ok: true,
        preview: makePreview({
          file_id: "f-ok",
          filename: "ok.csv",
          file_type: "CSV",
          items: [
            {
              transaction_date: "2026-12-01",
              raw_payee: "TEST",
              normalized_payee: "Test",
              amount: -5,
              currency: "CAD",
              is_duplicate: false,
              import_hash: "h1",
              confidence_score: 1,
            },
          ],
          total_parsed: 1,
          new_count: 1,
        }),
      },
    ]);

    expect(res.files).toHaveLength(3);
    expect(res.files[0].status).toBe("error");
    expect(res.files[1].status).toBe("holdings");
    expect(res.files[2].status).toBe("ok");
    expect(res.holdingsQueue).toHaveLength(1);
    expect(res.preview!.items).toHaveLength(1);
  });
});
