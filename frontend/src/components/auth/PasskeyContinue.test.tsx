import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { LockScreen } from "./LockScreen";
import { PasskeysPanel } from "../profile/PasskeysPanel";
import { ApiError, api } from "../../services/api";
import { readLastSignIn, rememberSignIn } from "../../utils/lastSignIn";
import * as webauthn from "../../utils/webauthn";

const EMAIL = "sam@example.com";
const begin = { session: "s", username: "u1", options: { challenge: "Y2hhbGxlbmdl" } };
const credential = { id: "c", rawId: "c", type: "public-key", response: {} };

const show = (onUnlocked = vi.fn()) => {
  render(<LockScreen onUnlocked={onUnlocked} authMode="cognito" />);
  return onUnlocked;
};
const continueButton = () => screen.getByRole("button", { name: "Continue with a passkey" }) as HTMLButtonElement;
const emailField = () => screen.getByLabelText("Email address") as HTMLInputElement;

describe("One-tap passkey sign-in", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(webauthn, "isPasskeySupported").mockReturnValue(true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("signs in with one tap, and only after the tap", async () => {
    rememberSignIn(EMAIL, "passkey");
    const beginSpy = vi.spyOn(api.auth, "cognitoPasskeyBegin").mockResolvedValue(begin);
    vi.spyOn(webauthn, "getPasskeyAssertion").mockResolvedValue(credential);
    vi.spyOn(api.auth, "cognitoPasskeyComplete").mockResolvedValue({ status: "authenticated", username: EMAIL });
    const onUnlocked = show();

    expect(screen.queryByLabelText("Email address")).toBeNull();
    expect(beginSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(continueButton());
    const describedBy = document.getElementById(continueButton().getAttribute("aria-describedby")!);
    expect(describedBy?.textContent).toContain(EMAIL);

    fireEvent.click(continueButton());
    await waitFor(() => expect(onUnlocked).toHaveBeenCalledTimes(1));
    expect(beginSpy).toHaveBeenCalledWith(EMAIL);
    expect(readLastSignIn()).toEqual({ email: EMAIL, passkey: true });
  });

  it("shows the form after a password sign-in, an older release, or nothing at all", () => {
    for (const setup of [
      () => rememberSignIn(EMAIL, "password"),
      () => localStorage.setItem("folio:last-email", EMAIL),
      () => localStorage.setItem("folio:last-sign-in", "passkey"),
    ]) {
      localStorage.clear();
      setup();
      const view = render(<LockScreen onUnlocked={vi.fn()} authMode="cognito" />);
      expect(emailField()).toBeDefined();
      expect(screen.queryByText("Back to passkey sign-in")).toBeNull();
      view.unmount();
    }
  });

  it("shows the form when the browser has no passkey support", () => {
    vi.mocked(webauthn.isPasskeySupported).mockReturnValue(false);
    rememberSignIn(EMAIL, "passkey");
    show();
    expect(emailField().value).toBe(EMAIL);
    expect(document.activeElement).toBe(emailField());
  });

  it("opens the form for a password or another account, and comes back", () => {
    rememberSignIn(EMAIL, "passkey");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Use your password" }));
    expect(emailField().value).toBe(EMAIL);
    expect(document.activeElement).toBe(screen.getByLabelText("Password"));

    fireEvent.click(screen.getByRole("button", { name: "Back to passkey sign-in" }));
    fireEvent.click(screen.getByRole("button", { name: "Use another account" }));
    expect(emailField().value).toBe("");
    expect(document.activeElement).toBe(emailField());

    fireEvent.click(screen.getByRole("button", { name: "Back to passkey sign-in" }));
    expect(screen.getByText(EMAIL)).toBeDefined();
  });

  it("stays put after a cancelled prompt", async () => {
    rememberSignIn(EMAIL, "passkey");
    vi.spyOn(api.auth, "cognitoPasskeyBegin").mockResolvedValue(begin);
    vi.spyOn(webauthn, "getPasskeyAssertion").mockRejectedValue(new DOMException("no", "NotAllowedError"));
    show();
    fireEvent.click(continueButton());
    await waitFor(() => expect(continueButton().disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens the form with the reason when the passkey is refused", async () => {
    rememberSignIn(EMAIL, "passkey");
    vi.spyOn(api.auth, "cognitoPasskeyBegin").mockRejectedValue(new ApiError("Passkey sign-in isn't available.", 401));
    show();
    fireEvent.click(continueButton());
    await waitFor(() => expect(emailField().value).toBe(EMAIL));
    expect(screen.getByRole("alert").textContent).toBe("Passkey sign-in isn't available.");
    expect(readLastSignIn()).toEqual({ email: EMAIL, passkey: false });
  });

  it.each([
    ["a lost connection", new TypeError("Failed to fetch"), /Couldn't reach Folio/],
    ["an expired attempt", new ApiError("Your sign-in session expired. Please sign in again.", 401), /expired/],
    ["too many attempts", new ApiError("Too many attempts.", 429), /Too many/],
  ])("keeps the button to try again after %s", async (_case, failure, text) => {
    rememberSignIn(EMAIL, "passkey");
    vi.spyOn(api.auth, "cognitoPasskeyBegin").mockRejectedValue(failure);
    show();
    fireEvent.click(continueButton());
    expect((await screen.findByRole("alert")).textContent).toMatch(text);
    expect(continueButton().disabled).toBe(false);
    expect(readLastSignIn().passkey).toBe(true);
  });

  it("closes an open prompt when switching to the form", async () => {
    rememberSignIn(EMAIL, "passkey");
    vi.spyOn(api.auth, "cognitoPasskeyBegin").mockResolvedValue(begin);
    const complete = vi.spyOn(api.auth, "cognitoPasskeyComplete");
    let signal: AbortSignal | undefined;
    vi.spyOn(webauthn, "getPasskeyAssertion").mockImplementation((_o, s) => {
      signal = s;
      return new Promise((_r, reject) => s?.addEventListener("abort", () => reject(new DOMException("", "AbortError"))));
    });
    show();
    fireEvent.click(continueButton());
    await waitFor(() => expect(signal).toBeDefined());
    fireEvent.click(screen.getByRole("button", { name: "Use your password" }));
    expect(signal!.aborted).toBe(true);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: /Use a passkey/ }) as HTMLButtonElement).disabled).toBe(false)
    );
    expect(complete).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("can't be switched away from once the passkey is accepted", async () => {
    rememberSignIn(EMAIL, "passkey");
    vi.spyOn(api.auth, "cognitoPasskeyBegin").mockResolvedValue(begin);
    vi.spyOn(webauthn, "getPasskeyAssertion").mockResolvedValue(credential);
    vi.spyOn(api.auth, "cognitoPasskeyComplete").mockReturnValue(new Promise(() => {}));
    show();
    fireEvent.click(continueButton());
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Use another account" }) as HTMLButtonElement).disabled).toBe(true)
    );
  });

  it("is offered after adding a passkey, and not after removing the last one", async () => {
    rememberSignIn(EMAIL, "password");
    const passkey = { credential_id: "c1", friendly_name: "Laptop", transports: [], created_at: null };
    vi.spyOn(api.passkeys, "list")
      .mockResolvedValueOnce({ passkeys: [] } as never)
      .mockResolvedValueOnce({ passkeys: [passkey] } as never)
      .mockResolvedValue({ passkeys: [] } as never);
    vi.spyOn(api.passkeys, "beginRegistration").mockResolvedValue({ options: {} } as never);
    vi.spyOn(webauthn, "createPasskeyCredential").mockResolvedValue(credential);
    vi.spyOn(api.passkeys, "completeRegistration").mockResolvedValue(undefined as never);
    vi.spyOn(api.passkeys, "remove").mockResolvedValue(undefined as never);

    render(<PasskeysPanel />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a passkey" }));
    await waitFor(() => expect(readLastSignIn().passkey).toBe(true));

    fireEvent.click(await screen.findByRole("button", { name: /Remove/ }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(readLastSignIn().passkey).toBe(false));
  });
});
