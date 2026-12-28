import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProfileModal } from "./ProfileModal";
import { api, ApiError } from "../../services/api";
import type { Me } from "../../types";
import { REVOKE_AFTER_MS } from "../../utils/download";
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
    const button = openBackup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(button);
    const name = `folio-backup-${todayIsoDate()}.db.zst`;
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
    expect((await screen.findByRole("alert")).textContent).toBe(shown);
  });
});
