// Messages between the MCP server (mcp-server/server.ts), the native messaging
// host (mcp-server/native-host.ts) and the extension (entrypoints/background.ts).
// All three import these types, so a change here fails the type check on
// whichever side drifts.
//
//   Claude session --MCP stdio--> server.ts --unix socket, one JSON line each way-->
//   native-host.ts (started by the browser) --native messaging--> extension

// Name the extension passes to runtime.connectNative, and the "name" in the
// host's native messaging manifest.
export const NATIVE_HOST_NAME = 'tab_manager';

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
  | { id: string; success: true; closed: number[]; failed: { id: number; error: string }[] }
  | { id: string; error: string };
