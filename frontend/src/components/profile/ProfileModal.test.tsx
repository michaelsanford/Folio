import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileModal } from "./ProfileModal";
import { api, ApiError } from "../../services/api";
import { clearSession, setSession } from "../../utils/session";
import { setAvatarPref } from "../../utils/avatarPref";
import * as webauthn from "../../utils/webauthn";

const baseMe = {
  user_key: "cognito:u1",
  email: "owner@example.com",
  display_name: "Michael",
  role: "OWNER" as const,
  member_id: "m1",
  can_edit: true,
  is_owner: true,
  can_manage_people: true,
  needs_welcome: false,
  shared_household: true,
};

describe("ProfileModal", () => {
  beforeEach(() => {
    localStorage.clear();
    setAvatarPref(null);
    clearSession();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    clearSession();
    vi.restoreAllMocks();
  });

  it("shows Avatar and About you without a Passkeys tab in local master-passphrase mode", () => {
    setSession({ ...baseMe, user_key: "owner", shared_household: false }, [], null);
    render(<ProfileModal isOpen onClose={() => {}} />);

    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Avatar", "About you", "Backup"]);
    expect(screen.queryByRole("tab", { name: "Passkeys" })).toBeNull();
  });

  it("shows Avatar and Passkeys tabs in Cognito mode and manages passkeys", async () => {
    setSession(baseMe, [], null);
    vi.spyOn(webauthn, "isPasskeySupported").mockReturnValue(true);

    const listSpy = vi
      .spyOn(api.passkeys, "list")
      .mockResolvedValueOnce({
        enabled: true,
        passkeys: [
          {
            credential_id: "cred-1",
            friendly_name: "MacBook Pro Touch ID",
            authenticator_attachment: "platform",
            transports: ["internal", "hybrid"],
            created_at: "2026-12-01T10:00:00Z",
          },
        ],
      })
      .mockResolvedValueOnce({
        enabled: true,
        passkeys: [
          {
            credential_id: "cred-1",
            friendly_name: "MacBook Pro Touch ID",
            authenticator_attachment: "platform",
            transports: ["internal", "hybrid"],
            created_at: "2026-12-01T10:00:00Z",
          },
          {
            credential_id: "cred-2",
            friendly_name: "1Password",
            authenticator_attachment: "cross-platform",
            transports: ["hybrid"],
            created_at: "2026-12-06T12:00:00Z",
          },
        ],
      })
      .mockResolvedValueOnce({
        enabled: true,
        passkeys: [
          {
            credential_id: "cred-2",
            friendly_name: "1Password",
            authenticator_attachment: "cross-platform",
            transports: ["hybrid"],
            created_at: "2026-12-06T12:00:00Z",
          },
        ],
      });

    const beginRegSpy = vi.spyOn(api.passkeys, "beginRegistration").mockResolvedValueOnce({
      options: { challenge: "abc" },
    });
    const newCred = {
      id: "cred-2",
      rawId: "cred-2",
      type: "public-key",
      response: { clientDataJSON: "x", attestationObject: "y" },
    };
    const createSpy = vi.spyOn(webauthn, "createPasskeyCredential").mockResolvedValueOnce(newCred);
    const completeRegSpy = vi
      .spyOn(api.passkeys, "completeRegistration")
      .mockResolvedValueOnce({ registered: true });
    const removeSpy = vi.spyOn(api.passkeys, "remove").mockResolvedValueOnce(undefined);

    render(<ProfileModal isOpen onClose={() => {}} />);

    expect(screen.getByRole("heading", { name: "Your profile" })).toBeDefined();
    fireEvent.click(screen.getByRole("tab", { name: "Passkeys" }));

    await waitFor(() => {
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByText("MacBook Pro Touch ID")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: /Add a passkey/i }));

    await waitFor(() => {
      expect(beginRegSpy).toHaveBeenCalledTimes(1);
      expect(createSpy).toHaveBeenCalledWith({ challenge: "abc" });
      expect(completeRegSpy).toHaveBeenCalledWith(newCred);
      expect(screen.getByText("1Password")).toBeDefined();
    });

    // Two-step removal confirmation, naming the passkey
    fireEvent.click(screen.getByRole("button", { name: "Remove MacBook Pro Touch ID" }));
    expect(removeSpy).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "Remove MacBook Pro Touch ID?" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));

    await waitFor(() => {
      expect(removeSpy).toHaveBeenCalledWith("cred-1");
      expect(screen.queryByText("MacBook Pro Touch ID")).toBeNull();
    });
  });

  it("shows a notice when the browser does not support passkeys", async () => {
    setSession(baseMe, [], null);
    vi.spyOn(webauthn, "isPasskeySupported").mockReturnValue(false);
    vi.spyOn(api.passkeys, "list").mockResolvedValueOnce({ enabled: true, passkeys: [] });

    render(<ProfileModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Passkeys" }));

    await waitFor(() => {
      expect(screen.getByText(/Passkeys aren't supported in this browser/i)).toBeDefined();
    });
    expect(screen.queryByRole("button", { name: /Add a passkey/i })).toBeNull();
  });

  it("is a dialog named by its title that Escape closes", () => {
    setSession(baseMe, [], null);
    const onClose = vi.fn();
    render(<ProfileModal isOpen onClose={onClose} />);
    fireEvent(screen.getByRole("dialog", { name: "Your profile" }), new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves between tabs with the arrow keys, Home and End, with a roving tabindex", async () => {
    setSession(baseMe, [], null);
    vi.spyOn(api.passkeys, "list").mockResolvedValue({ enabled: true, passkeys: [] });
    render(<ProfileModal isOpen onClose={() => {}} />);
    const avatar = screen.getByRole("tab", { name: "Avatar" });
    const about = screen.getByRole("tab", { name: "About you" });
    const passkeys = screen.getByRole("tab", { name: "Passkeys" });
    expect(avatar.getAttribute("tabindex")).toBe("0");
    expect(passkeys.getAttribute("tabindex")).toBe("-1");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(avatar.id);
    expect(avatar.getAttribute("aria-controls")).toBe(screen.getByRole("tabpanel").id);

    fireEvent.keyDown(avatar, { key: "ArrowRight" });
    expect(document.activeElement).toBe(about);
    fireEvent.keyDown(about, { key: "ArrowRight" });
    expect(passkeys.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(passkeys);
    expect(passkeys.getAttribute("tabindex")).toBe("0");
    await waitFor(() => expect(screen.getByText("No passkeys added yet.")).toBeDefined());

    const backup = screen.getByRole("tab", { name: "Backup" });
    fireEvent.keyDown(passkeys, { key: "ArrowRight" });
    expect(backup.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(backup, { key: "ArrowRight" });
    expect(avatar.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(avatar, { key: "End" });
    expect(backup.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(backup, { key: "Home" });
    expect(avatar.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(avatar, { key: "ArrowLeft" });
    expect(backup.getAttribute("aria-selected")).toBe("true");
  });

  it("shows a failed passkey removal inline and never calls alert", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    setSession(baseMe, [], null);
    vi.spyOn(webauthn, "isPasskeySupported").mockReturnValue(true);
    vi.spyOn(api.passkeys, "list").mockResolvedValue({
      enabled: true,
      passkeys: [
        { credential_id: "c1", friendly_name: "Laptop", authenticator_attachment: "platform", transports: [], created_at: "2026-12-01T10:00:00Z" },
      ],
    });
    vi.spyOn(api.passkeys, "remove").mockRejectedValue(new ApiError("Not allowed.", 403));
    render(<ProfileModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Passkeys" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t remove Laptop. Not allowed.");
    expect(alertSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("shows the AI & MCP tab when mcpEnabled is true and hides it when false", async () => {
    setSession(baseMe, [], null, false);
    const { rerender } = render(<ProfileModal isOpen onClose={() => {}} />);
    expect(screen.queryByRole("tab", { name: "AI & MCP" })).toBeNull();

    setSession(baseMe, [], null, true);
    vi.spyOn(api.mcp, "getAccess").mockResolvedValueOnce({ grants: [], tokens: [] });
    rerender(<ProfileModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "AI & MCP" }));
    await waitFor(() => expect(screen.getByText("Remote MCP endpoint")).toBeDefined());
  });
});
