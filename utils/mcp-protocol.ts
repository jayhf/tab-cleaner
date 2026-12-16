// Messages between the MCP server (mcp-server/server.ts), the native messaging
// host (mcp-server/native-host.ts) and the extension (entrypoints/background.ts).
// All three import these types, so a change here fails the type check on
// whichever side drifts.
//
//   Claude session --MCP stdio--> server.ts --unix socket, one JSON line each way-->
//   native-host.ts (started by the browser) --native messaging--> extension
//
// Most requests go to the extension, which owns the browser's tabs. One,
// device_tabs, is answered by the native host itself: it reads the tabs of the
// user's other devices from Firefox Sync's local copy (mcp-server/synced-tabs.ts),
// which no extension API exposes. The extension asks it too, for the tabs
// page's "From Device".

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

// A tab open on another device, as Firefox Sync last saw it.
export interface DeviceTab {
  title: string;
  url: string;
  // ms since epoch; 0 if the device didn't say
  lastUsed: number;
}

export interface SyncedDevice {
  // Mozilla account device id
  id: string;
  name: string;
  // "mobile", "desktop", "tablet", ... or "" if unknown
  deviceType: string;
  // When the device last uploaded its tabs (the sync server's clock), ms since epoch
  lastSynced: number;
  tabs: DeviceTab[];
}

export type DeviceTabsResult =
  | {
      devices: SyncedDevice[];
      // When this browser last downloaded tabs from the sync server, ms since epoch
      lastDownloaded: number | null;
    }
  | { error: string };

export interface DeviceTabsRequest {
  type: 'device_tabs';
  id: string;
}

export type DeviceTabsResponse = { type: 'device_tabs_result'; id: string } & DeviceTabsResult;

// One JSON line each way on the unix socket.
export type SocketRequest = McpRequest | DeviceTabsRequest;
export type SocketResponse = McpResponse | DeviceTabsResponse;

// Over native messaging.
export type HostToExtension = McpRequest | DeviceTabsResponse;
export type ExtensionToHost = McpResponse | DeviceTabsRequest;

// From the tabs page to the background script (runtime.sendMessage), which
// answers with a DeviceTabsResult.
export interface PageDeviceTabsRequest {
  type: 'device_tabs';
}
