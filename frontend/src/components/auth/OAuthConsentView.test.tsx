import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OAuthConsentView } from "./OAuthConsentView";
import { api, ApiError } from "../../services/api";

const baseCtx = {
  client_id: "folio_cli_123",
  client_name: "ChatGPT",
  is_cimd: true,
  redirect_uri: "https://chatgpt.com/cb",
  redirect_host: "chatgpt.com",
  requested_scopes: ["mcp:read", "mcp:write"],
  can_grant_write: true,
  resource: "https://folio.example.com/mcp",
  state: "st-1",
  user_label: "Michael",
  user_role: "OWNER" as const,
};

const search =
  "?response_type=code&client_id=folio_cli_123&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&code_challenge=abc&code_challenge_method=S256&scope=mcp%3Aread+mcp%3Awrite&state=st-1";

describe("OAuthConsentView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders consent details and submits approved decision", async () => {
    vi.spyOn(api.oauth, "getAuthorizeContext").mockResolvedValueOnce(baseCtx);
    const decideSpy = vi
      .spyOn(api.oauth, "submitDecision")
      .mockResolvedValueOnce({ redirect_to: "https://chatgpt.com/cb?code=c1&state=st-1" });
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      value: { ...window.location, assign: assignMock },
      writable: true,
      configurable: true,
    });

    render(<OAuthConsentView search={search} onCancelToApp={() => {}} />);

    await waitFor(() => {
      expect(screen.getByText("ChatGPT")).toBeDefined();
      expect(screen.getByText("Unverified name")).toBeDefined();
    });
    expect(screen.getByText("chatgpt.com")).toBeDefined();
    expect(screen.queryByText(/verified metadata|registered client/i)).toBeNull();

    const write = screen.getByRole("checkbox", { name: /mcp:write/ }) as HTMLInputElement;
    expect(write.checked).toBe(false);
    fireEvent.click(write);
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          approved: true,
          client_id: "folio_cli_123",
          granted_scopes: ["mcp:read", "mcp:write"],
        })
      );
      expect(assignMock).toHaveBeenCalledWith("https://chatgpt.com/cb?code=c1&state=st-1");
    });
  });

  it("grants reading only unless the person ticks changing data", async () => {
    vi.spyOn(api.oauth, "getAuthorizeContext").mockResolvedValueOnce(baseCtx);
    const decideSpy = vi.spyOn(api.oauth, "submitDecision").mockRejectedValueOnce(new ApiError("Stop here.", 400));

    render(<OAuthConsentView search={search} onCancelToApp={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));

    await waitFor(() =>
      expect(decideSpy).toHaveBeenCalledWith(expect.objectContaining({ granted_scopes: ["mcp:read"] }))
    );
  });

  it("disables write checkbox for VIEWER users", async () => {
    vi.spyOn(api.oauth, "getAuthorizeContext").mockResolvedValueOnce({
      ...baseCtx,
      can_grant_write: false,
      user_role: "VIEWER",
    });

    render(<OAuthConsentView search={search} onCancelToApp={() => {}} />);
    await waitFor(() =>
      expect(screen.getByText(/Unavailable because your account is View only/i)).toBeDefined()
    );

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes[1].disabled).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
  });

  it("handles Deny and error states cleanly", async () => {
    vi.spyOn(api.oauth, "getAuthorizeContext").mockRejectedValueOnce(
      new ApiError("Unknown client_id.", 400)
    );
    const onCancel = vi.fn();
    render(<OAuthConsentView search={search} onCancelToApp={onCancel} />);

    expect((await screen.findByRole("alert")).textContent).toContain("Unknown client_id.");
    fireEvent.click(screen.getByRole("button", { name: "Return to Folio" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
