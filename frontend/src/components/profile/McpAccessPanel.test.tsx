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

  it("switches client setup tabs with clicks and keyboard and copies each command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    vi.spyOn(api.mcp, "getAccess").mockResolvedValue({ grants: [], tokens: [] });

    const endpoint = `${window.location.origin}/mcp`;
    render(<McpAccessPanel />);
    await waitFor(() => expect(screen.getByRole("tablist", { name: "MCP client setup" })).toBeDefined());

    // Default tab: Claude Code
    const claudeTab = screen.getByRole("tab", { name: "Claude Code" });
    const codexTab = screen.getByRole("tab", { name: "Codex" });
    const agyTab = screen.getByRole("tab", { name: "Antigravity (Agy)" });
    const desktopTab = screen.getByRole("tab", { name: "Desktop apps" });

    expect(claudeTab.getAttribute("aria-selected")).toBe("true");
    const claudeCmd = `claude mcp add --transport http folio ${endpoint}`;
    expect(screen.getByText(claudeCmd)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Copy Claude Code install command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(claudeCmd));

    // ArrowRight -> Codex
    fireEvent.keyDown(claudeTab, { key: "ArrowRight" });
    expect(codexTab.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(codexTab);
    const codexAddCmd = `codex mcp add folio --url ${endpoint}`;
    const codexLoginCmd = "codex mcp login folio";
    expect(screen.getByText(codexAddCmd)).toBeDefined();
    expect(screen.getByText(codexLoginCmd)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Copy Codex add command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(codexAddCmd));
    fireEvent.click(screen.getByRole("button", { name: "Copy Codex login command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(codexLoginCmd));

    // Click -> Antigravity (Agy)
    fireEvent.click(agyTab);
    expect(agyTab.getAttribute("aria-selected")).toBe("true");
    const agyCmd = `agy mcp add --header "Authorization: Bearer folio_pat_YOUR_TOKEN" folio ${endpoint}`;
    expect(screen.getByText(agyCmd)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Copy Antigravity install command" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(agyCmd));

    // End -> Desktop apps, Home -> Claude Code
    fireEvent.keyDown(agyTab, { key: "End" });
    expect(desktopTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText(/Cursor & other JSON clients/i)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Copy desktop JSON configuration" }));
    await waitFor(() => {
      const lastArg = writeText.mock.calls.at(-1)?.[0] as string;
      expect(JSON.parse(lastArg).mcpServers.folio.url).toBe(endpoint);
    });

    fireEvent.keyDown(desktopTab, { key: "Home" });
    expect(claudeTab.getAttribute("aria-selected")).toBe("true");
  });

  it("renders one-button-copy install sections under a newly created token", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    vi.spyOn(api.mcp, "getAccess").mockResolvedValue({ grants: [], tokens: [] });
    const mintedToken = "folio_pat_minted_value_xyz";
    vi.spyOn(api.mcp, "createToken").mockResolvedValueOnce({
      id: "tok-new",
      token: mintedToken,
      label: "CLI token",
      token_prefix: "folio_pat_minted",
      scopes: ["mcp:read"],
      created_at: "2026-12-20T10:00:00Z",
      expires_at: "2027-03-20T10:00:00Z",
      last_used_at: null,
    });

    const endpoint = `${window.location.origin}/mcp`;
    render(<McpAccessPanel />);
    await waitFor(() => expect(screen.getByLabelText("Token label")).toBeDefined());

    fireEvent.change(screen.getByLabelText("Token label"), { target: { value: "CLI token" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));

    await waitFor(() => expect(screen.getByText(mintedToken)).toBeDefined());

    expect(screen.getByRole("heading", { name: "Install for Claude" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Install for Antigravity (Agy)" })).toBeDefined();
    expect(screen.getByRole("heading", { name: "Install for Codex" })).toBeDefined();

    const claudeTokenCmd = `claude mcp add --transport http folio ${endpoint} --header "Authorization: Bearer ${mintedToken}"`;
    const agyTokenCmd = `agy mcp add --header "Authorization: Bearer ${mintedToken}" folio ${endpoint}`;
    const codexTokenCmd = `codex mcp add folio --url ${endpoint} --bearer-token-env-var FOLIO_MCP_TOKEN`;

    const claudeCopyBtn = screen.getByRole("button", { name: "Copy Install for Claude command" });
    fireEvent.click(claudeCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(claudeTokenCmd);
      expect(claudeCopyBtn.textContent).toContain("Copied");
    });

    const agyCopyBtn = screen.getByRole("button", { name: "Copy Install for Antigravity command" });
    fireEvent.click(agyCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(agyTokenCmd);
      expect(agyCopyBtn.textContent).toContain("Copied");
    });

    const codexCopyBtn = screen.getByRole("button", { name: "Copy Install for Codex command" });
    fireEvent.click(codexCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(codexTokenCmd);
      expect(codexCopyBtn.textContent).toContain("Copied");
    });

    const codexTomlCopyBtn = screen.getByRole("button", { name: "Copy Codex config.toml snippet" });
    fireEvent.click(codexTomlCopyBtn);
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        `[mcp_servers.folio]\nurl = "${endpoint}"\nhttp_headers = { Authorization = "Bearer ${mintedToken}" }`
      );
    });
  });
});
