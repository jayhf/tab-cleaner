// Messages between the MCP server (mcp-server/server.ts) and the extension
// (entrypoints/background.ts) over ws://localhost:MCP_PORT. Both ends import
// these types, so a change here fails the type check on whichever side drifts.

export const MCP_PORT = 18247;

export interface FormattedTab {
  id: number;
  title: string;
  url: string;
  favIconUrl: string;
  lastAccessed: number;
  windowId: number;
  active: boolean;
  pinned: boolean;
  incognito: boolean;
}

export type McpRequestBody =
  | { type: 'list_tabs'; includeIncognito?: boolean }
  | { type: 'search_tabs'; query: string; includeIncognito?: boolean }
  | { type: 'close_tabs'; tabIds: number[] };

export type McpRequest = McpRequestBody & { id: string };

export type McpResponse =
  | { id: string; tabs: FormattedTab[] }
  // failed is absent from extensions older than 1.1.
  | { id: string; success: true; closed: number[]; failed?: { id: number; error: string }[] }
  | { id: string; error: string };
