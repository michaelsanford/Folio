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

  it("displays endpoint, creates a PAT (one-time reveal), and revokes tokens and grants", async () => {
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

    fireEvent.change(screen.getByLabelText("Token label"), {
      target: { value: "Antigravity laptop" },
    });
    fireEvent.click(screen.getByLabelText(/Allow creating and editing data/i));
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith({
        label: "Antigravity laptop",
        scopes: ["mcp:read", "mcp:write"],
        expires_in_days: 90,
      });
      expect(screen.getByText("folio_pat_secret_once_value")).toBeDefined();
    });

    fireEvent.click(screen.getByRole("button", { name: "Revoke Claude Desktop" }));
    await waitFor(() => expect(revokeGrantSpy).toHaveBeenCalledWith("fam-1"));

    fireEvent.click(screen.getByRole("button", { name: "Revoke token Antigravity laptop" }));
    await waitFor(() => expect(revokeTokSpy).toHaveBeenCalledWith("tok-1"));
    expect(getAccess).toHaveBeenCalled();
  });
});
