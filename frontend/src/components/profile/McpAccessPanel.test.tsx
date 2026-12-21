import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { McpAccessPanel } from "./McpAccessPanel";
import { api } from "../../services/api";
import { clearSession, setSession } from "../../utils/session";

const ownerMe = {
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

describe("McpAccessPanel", () => {
  beforeEach(() => {
    clearSession();
    setSession(ownerMe, [], null, true);
    vi.restoreAllMocks();
  });

  it("displays endpoint, creates a PAT with default 90-day date, and confirms revokes", async () => {
    const getAccess = vi
      .spyOn(api.mcp, "getAccess")
      .mockResolvedValueOnce({
        grants: [
          {
            family_id: "fam-1",
            client_id: "folio_cli_1",
            client_name: "Claude Desktop",
            scopes: ["mcp:read"],
            created_at: "2026-12-01T10:00:00Z",
            last_used_at: "2026-12-10T10:00:00Z",
          },
        ],
        tokens: [],
      })
      .mockResolvedValueOnce({
        grants: [
          {
            family_id: "fam-1",
            client_id: "folio_cli_1",
            client_name: "Claude Desktop",
            scopes: ["mcp:read"],
            created_at: "2026-12-01T10:00:00Z",
            last_used_at: "2026-12-10T10:00:00Z",
          },
        ],
        tokens: [
          {
            id: "tok-1",
            label: "Antigravity laptop",
            token_prefix: "folio_pat_abcdef",
            scopes: ["mcp:read", "mcp:write"],
            created_at: "2026-12-20T10:00:00Z",
            expires_at: "2027-03-20T10:00:00Z",
            last_used_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({
        grants: [],
        tokens: [
          {
            id: "tok-1",
            label: "Antigravity laptop",
            token_prefix: "folio_pat_abcdef",
            scopes: ["mcp:read", "mcp:write"],
            created_at: "2026-12-20T10:00:00Z",
            expires_at: "2027-03-20T10:00:00Z",
            last_used_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ grants: [], tokens: [] });

    const createSpy = vi.spyOn(api.mcp, "createToken").mockResolvedValueOnce({
      id: "tok-1",
      token: "folio_pat_secret_once_value",
      label: "Antigravity laptop",
      token_prefix: "folio_pat_abcdef",
      scopes: ["mcp:read", "mcp:write"],
      created_at: "2026-12-20T10:00:00Z",
      expires_at: "2027-03-20T10:00:00Z",
      last_used_at: null,
    });
    const revokeGrantSpy = vi.spyOn(api.mcp, "revokeGrant").mockResolvedValueOnce(undefined);
    const revokeTokSpy = vi.spyOn(api.mcp, "revokeToken").mockResolvedValueOnce(undefined);

    render(<McpAccessPanel />);

    await waitFor(() => expect(screen.getByText("Claude Desktop")).toBeDefined());
    expect(screen.getByText(`${window.location.origin}/mcp`)).toBeDefined();
    expect(screen.getByText("No personal access tokens yet.")).toBeDefined();

    fireEvent.change(screen.getByLabelText("Token label"), {
      target: { value: "Antigravity laptop" },
    });
    fireEvent.click(screen.getByLabelText(/Allow creating and editing data/i));
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith({
        label: "Antigravity laptop",
        scopes: ["mcp:read", "mcp:write"],
        expires_in_days: null,
        expires_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      });
      expect(screen.getByText("folio_pat_secret_once_value")).toBeDefined();
    });

    // Inline confirmation: Cancel keeps the grant active.
    fireEvent.click(screen.getByRole("button", { name: "Revoke Claude Desktop" }));
    expect(revokeGrantSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(revokeGrantSpy).not.toHaveBeenCalled();

    // Confirming revokes the grant.
    fireEvent.click(screen.getByRole("button", { name: "Revoke Claude Desktop" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
    await waitFor(() => expect(revokeGrantSpy).toHaveBeenCalledWith("fam-1"));

    // Confirming revokes the token.
    fireEvent.click(screen.getByRole("button", { name: "Revoke token Antigravity laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Yes, revoke" }));
    await waitFor(() => expect(revokeTokSpy).toHaveBeenCalledWith("tok-1"));
    expect(getAccess).toHaveBeenCalled();
  });

  it("supports picking a custom expiration date and choosing No expiration", async () => {
    vi.spyOn(api.mcp, "getAccess").mockResolvedValue({ grants: [], tokens: [] });
    const createSpy = vi
      .spyOn(api.mcp, "createToken")
      .mockResolvedValueOnce({
        id: "tok-date",
        token: "folio_pat_date_token",
        label: "Custom Date",
        token_prefix: "folio_pat_date01",
        scopes: ["mcp:read"],
        created_at: "2026-12-20T10:00:00Z",
        expires_at: "2027-06-15T23:59:59Z",
        last_used_at: null,
      })
      .mockResolvedValueOnce({
        id: "tok-never",
        token: "folio_pat_never_token",
        label: "Long Lived",
        token_prefix: "folio_pat_xxxxxx",
        scopes: ["mcp:read"],
        created_at: "2026-12-20T10:00:00Z",
        expires_at: null,
        last_used_at: null,
      });

    render(<McpAccessPanel />);
    await waitFor(() => expect(screen.getByLabelText("Expiration date")).toBeDefined());

    fireEvent.change(screen.getByLabelText("Token label"), { target: { value: "Custom Date" } });
    fireEvent.change(screen.getByLabelText("Expiration date"), {
      target: { value: "2027-06-15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenNthCalledWith(1, {
        label: "Custom Date",
        scopes: ["mcp:read"],
        expires_in_days: null,
        expires_at: "2027-06-15",
      });
    });

    fireEvent.change(screen.getByLabelText("Token label"), { target: { value: "Long Lived" } });
    fireEvent.click(screen.getByRole("button", { name: "No expiration" }));
    expect((screen.getByLabelText("Expiration date") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/Never expires/i)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenNthCalledWith(2, {
        label: "Long Lived",
        scopes: ["mcp:read"],
        expires_in_days: null,
        expires_at: null,
      });
    });
  });
});
