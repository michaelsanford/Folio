import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProfileModal } from "./ProfileModal";
import { api } from "../../services/api";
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

  it("shows Avatar-only without Passkeys tab in local master-passphrase mode", () => {
    setSession({ ...baseMe, user_key: "owner", shared_household: false }, [], null);
    render(<ProfileModal isOpen onClose={() => {}} />);

    expect(screen.getByRole("heading", { name: "Your avatar" })).toBeDefined();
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

    // Two-step removal confirmation
    fireEvent.click(screen.getByRole("button", { name: "Remove MacBook Pro Touch ID" }));
    expect(removeSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm remove" }));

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
});
