export const DEFAULT_MCP_SERVER_NAME = "folio";
export const PLACEHOLDER_MCP_TOKEN = "folio_pat_YOUR_TOKEN";
export const CODEX_TOKEN_ENV_VAR = "FOLIO_MCP_TOKEN";

/** Claude Code CLI command using OAuth 2.1 browser sign-in. */
export function buildClaudeOAuthCommand(
  endpointUrl: string,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return `claude mcp add --transport http ${serverName} ${endpointUrl}`;
}

/** Claude Code CLI command using a static Personal Access Token Bearer header. */
export function buildClaudeTokenCommand(
  endpointUrl: string,
  token: string,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return `claude mcp add --transport http ${serverName} ${endpointUrl} --header "Authorization: Bearer ${token}"`;
}

/** OpenAI Codex CLI command to register a remote HTTP MCP server for OAuth 2.1. */
export function buildCodexOAuthAddCommand(
  endpointUrl: string,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return `codex mcp add ${serverName} --url ${endpointUrl}`;
}

/** OpenAI Codex CLI command to complete OAuth 2.1 sign-in for a registered server. */
export function buildCodexOAuthLoginCommand(serverName = DEFAULT_MCP_SERVER_NAME): string {
  return `codex mcp login ${serverName}`;
}

/** OpenAI Codex CLI command referencing an environment variable for the Bearer token. */
export function buildCodexTokenCommand(
  endpointUrl: string,
  serverName = DEFAULT_MCP_SERVER_NAME,
  envVar = CODEX_TOKEN_ENV_VAR
): string {
  return `codex mcp add ${serverName} --url ${endpointUrl} --bearer-token-env-var ${envVar}`;
}

/** ~/.codex/config.toml snippet embedding a static Authorization Bearer header. */
export function buildCodexTomlSnippet(
  endpointUrl: string,
  token: string,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return `[mcp_servers.${serverName}]\nurl = "${endpointUrl}"\nhttp_headers = { Authorization = "Bearer ${token}" }`;
}

/**
 * Antigravity (`agy`) CLI command using a Personal Access Token Bearer header.
 * Flags must precede `<name>` because `agy mcp add` rejects trailing flags.
 */
export function buildAgyTokenCommand(
  endpointUrl: string,
  token = PLACEHOLDER_MCP_TOKEN,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return `agy mcp add --header "Authorization: Bearer ${token}" ${serverName} ${endpointUrl}`;
}

/** JSON configuration snippet for Cursor and other mcpServers-based desktop clients. */
export function buildDesktopJsonSnippet(
  endpointUrl: string,
  token = PLACEHOLDER_MCP_TOKEN,
  serverName = DEFAULT_MCP_SERVER_NAME
): string {
  return JSON.stringify(
    {
      mcpServers: {
        [serverName]: {
          url: endpointUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2
  );
}
