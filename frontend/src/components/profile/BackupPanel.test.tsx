import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileModal } from "./ProfileModal";
import { api, ApiError } from "../../services/api";
import type { Me } from "../../types";
import { REVOKE_AFTER_MS } from "../../utils/download";
import { sha256Hex } from "../../utils/sha256";
import { readZip } from "../../test/readZip";
import { todayIsoDate } from "../../utils/format";
import { clearSession, setSession } from "../../utils/session";

const owner: Me = {
  user_key: "u",
  email: "o@example.com",
  display_name: "O",
  role: "OWNER",
  member_id: null,
  can_edit: true,
  is_owner: true,
  can_manage_people: true,
  needs_welcome: false,
  shared_household: false,
};

const bytes = (text: string) => new TextEncoder().encode(text);
const receipt = async (id: string, text: string) => ({
  id,
  filename: `${id}.jpg`,
  path: `receipts/house/2026/${id}`,
  sha256: await sha256Hex(bytes(text)),
  size_bytes: bytes(text).length,
});
const withReceipts = async (...ids: string[]) => {
  const list = await Promise.all(ids.map((id) => receipt(id, `file ${id}`)));
  vi.spyOn(api, "downloadBackup").mockResolvedValue(new Blob(["db"]));
  vi.spyOn(api, "getBackupReceipts").mockResolvedValue(list);
  return vi.spyOn(api, "getReceiptFile").mockImplementation(async (id) => new Blob([`file ${id}`]));
};
const saved = async () => {
  const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob;
  return readZip(new Uint8Array(await blob.arrayBuffer()));
};

const openBackup = () => {
  setSession(owner, []);
  render(<ProfileModal isOpen onClose={() => {}} />);
  fireEvent.click(screen.getByRole("tab", { name: "Backup" }));
  return screen.getByRole("button", { name: "Download backup" });
};

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:backup");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearSession();
});

describe("Backup", () => {
  it("downloads a dated file for an owner and revokes its address", async () => {
    const send = vi.spyOn(api, "downloadBackup").mockResolvedValue(new Blob(["x"]));
    vi.spyOn(api, "getBackupReceipts").mockResolvedValue([]);
    const button = openBackup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(button);
    const name = `folio-backup-${todayIsoDate()}.zip`;
    expect(await screen.findByText(`Saved ${name}`)).toBeDefined();
    expect(send).toHaveBeenCalledTimes(1);
    const link = vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe(name);
    vi.advanceTimersByTime(REVOKE_AFTER_MS);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:backup");
  });

  it.each([
    ["member", { ...owner, role: "MEMBER" as const, is_owner: false }],
    ["viewer", { ...owner, role: "VIEWER" as const, is_owner: false, can_edit: false }],
  ])("is hidden from a %s", (_, me) => {
    setSession(me, []);
    render(<ProfileModal isOpen onClose={() => {}} />);
    expect(screen.queryByRole("tab", { name: "Backup" })).toBeNull();
  });

  it.each([
    [new ApiError("Only an owner can do this.", 403), "Only an owner can do this."],
    [new ApiError("This household is too large to download here.", 413, "backup_too_large"), "This household is too large to download here."],
    [new TypeError("fetch"), "Couldn't download the backup. Couldn't reach Folio. Check your connection and try again."],
  ])("explains a failure", async (error, shown) => {
    vi.spyOn(api, "downloadBackup").mockRejectedValue(error);
    fireEvent.click(openBackup());
    expect((await screen.findByRole("alert")).textContent).toBe(`${shown} Nothing was saved.`);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("saves nothing when the list of receipts fails", async () => {
    await withReceipts("a");
    vi.spyOn(api, "getBackupReceipts").mockRejectedValue(new TypeError("fetch"));
    fireEvent.click(openBackup());
    expect((await screen.findByRole("alert")).textContent).toContain("Nothing was saved.");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("puts each receipt in the .zip, a few at a time, showing progress", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const fetch = await withReceipts(...ids);
    const waiting: (() => void)[] = [];
    fetch.mockImplementation(
      (id) => new Promise((done) => waiting.push(() => done(new Blob([`file ${id}`])))),
    );
    fireEvent.click(openBackup());
    expect(await screen.findByText("Adding receipt 3 of 5")).toBeDefined();
    expect(fetch).toHaveBeenCalledTimes(3);
    while (!screen.queryByText(/^Saved /)) {
      waiting.shift()?.();
      await new Promise((r) => setTimeout(r, 1));
    }
    const files = await saved();
    expect(Object.keys(files).sort()).toEqual(
      ["checksums.txt", "folio-backup.db.zst", ...ids.map((id) => `receipts/house/2026/${id}`)],
    );
    expect(files["receipts/house/2026/c"]).toBe("file c");
    expect(files["checksums.txt"]).toContain(`${await sha256Hex(bytes("db"))}  folio-backup.db.zst\n`);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves out and names a receipt that can't be fetched or has changed", async () => {
    const fetch = await withReceipts("good", "gone", "altered");
    fetch.mockImplementation(async (id) => {
      if (id === "gone") throw new ApiError("Unavailable", 503);
      return new Blob([id === "altered" ? "something else" : `file ${id}`]);
    });
    fireEvent.click(openBackup());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("2 receipt files couldn't be included.");
    expect([...alert.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["altered.jpg", "gone.jpg"]);
    const files = await saved();
    expect(files["missing.txt"]).toBe("receipts/house/2026/altered\nreceipts/house/2026/gone\n");
    expect(files["receipts/house/2026/altered"]).toBeUndefined();
    expect(files["receipts/house/2026/good"]).toBe("file good");
  });

  it("stops and saves nothing when closed part way", async () => {
    const fetch = await withReceipts("a", "b", "c", "d");
    const waiting: (() => void)[] = [];
    fetch.mockImplementation((id) => new Promise((done) => waiting.push(() => done(new Blob([`file ${id}`])))));
    fireEvent.click(openBackup());
    await screen.findByText("Adding receipt 3 of 4");
    cleanup();
    waiting.forEach((release) => release());
    await new Promise((r) => setTimeout(r, 20));
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
});
