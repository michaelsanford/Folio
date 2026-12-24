import { describe, expect, it } from "vitest";
import {
  CODEX_TOKEN_ENV_VAR,
  DEFAULT_MCP_SERVER_NAME,
  PLACEHOLDER_MCP_TOKEN,
  buildAgyTokenCommand,
  buildClaudeOAuthCommand,
  buildClaudeTokenCommand,
  buildCodexOAuthAddCommand,
  buildCodexOAuthLoginCommand,
  buildCodexTokenCommand,
  buildCodexTomlSnippet,
  buildDesktopJsonSnippet,
} from "./mcpInstallCommands";

const URL = "https://folio.example.com/mcp";
const SAMPLE_PAT = "folio_pat_example";

describe("mcpInstallCommands", () => {
  it("builds Claude Code OAuth and PAT commands", () => {
    expect(buildClaudeOAuthCommand(URL)).toBe(
      `claude mcp add --transport http ${DEFAULT_MCP_SERVER_NAME} ${URL}`
    );
    expect(buildClaudeOAuthCommand(URL, "my-folio")).toBe(
      `claude mcp add --transport http my-folio ${URL}`
    );
    expect(buildClaudeTokenCommand(URL, SAMPLE_PAT)).toBe(
      `claude mcp add --transport http ${DEFAULT_MCP_SERVER_NAME} ${URL} --header "Authorization: Bearer ${SAMPLE_PAT}"`
    );
    expect(buildClaudeTokenCommand(URL, SAMPLE_PAT, "my-folio")).toBe(
      `claude mcp add --transport http my-folio ${URL} --header "Authorization: Bearer ${SAMPLE_PAT}"`
    );
  });

  it("builds Codex OAuth, env-var PAT, and config.toml snippets", () => {
    expect(buildCodexOAuthAddCommand(URL)).toBe(
      `codex mcp add ${DEFAULT_MCP_SERVER_NAME} --url ${URL}`
    );
    expect(buildCodexOAuthLoginCommand()).toBe(`codex mcp login ${DEFAULT_MCP_SERVER_NAME}`);
    expect(buildCodexOAuthLoginCommand("my-folio")).toBe("codex mcp login my-folio");
    expect(buildCodexTokenCommand(URL)).toBe(
      `codex mcp add ${DEFAULT_MCP_SERVER_NAME} --url ${URL} --bearer-token-env-var ${CODEX_TOKEN_ENV_VAR}`
    );
    expect(buildCodexTokenCommand(URL, "my-folio", "CUSTOM_TOKEN")).toBe(
      "codex mcp add my-folio --url https://folio.example.com/mcp --bearer-token-env-var CUSTOM_TOKEN"
    );
    expect(buildCodexTomlSnippet(URL, SAMPLE_PAT)).toBe(
      `[mcp_servers.${DEFAULT_MCP_SERVER_NAME}]\nurl = "${URL}"\nhttp_headers = { Authorization = "Bearer ${SAMPLE_PAT}" }`
    );
  });

  it("builds Antigravity command with --header placed before server name", () => {
    const placeholderCmd = buildAgyTokenCommand(URL);
    expect(placeholderCmd).toBe(
      `agy mcp add --header "Authorization: Bearer ${PLACEHOLDER_MCP_TOKEN}" ${DEFAULT_MCP_SERVER_NAME} ${URL}`
    );

    const tokenCmd = buildAgyTokenCommand(URL, SAMPLE_PAT, "my-folio");
    expect(tokenCmd).toBe(
      `agy mcp add --header "Authorization: Bearer ${SAMPLE_PAT}" my-folio ${URL}`
    );
    expect(tokenCmd.indexOf("--header")).toBeLessThan(tokenCmd.indexOf("my-folio"));
  });

  it("builds valid desktop JSON snippet", () => {
    const raw = buildDesktopJsonSnippet(URL, SAMPLE_PAT);
    expect(JSON.parse(raw)).toEqual({
      mcpServers: {
        [DEFAULT_MCP_SERVER_NAME]: {
          url: URL,
          headers: { Authorization: `Bearer ${SAMPLE_PAT}` },
        },
      },
    });

    const defaultParsed = JSON.parse(buildDesktopJsonSnippet(URL));
    expect(defaultParsed.mcpServers.folio.headers.Authorization).toBe(
      `Bearer ${PLACEHOLDER_MCP_TOKEN}`
    );
  });
});
