# Tab Cleaner

Browser extension for managing tabs with optional MCP support for Claude. Supports Chrome and Firefox from a single codebase using WXT.

## Features

- Tabs grouped by domain, sorted by last accessed time
- Duplicate tab detection (same URL, different query params) with "Keep 1" and "Close All" buttons
- Cleanup rules: mark domains for auto-cleanup, then close all matching tabs with one click
- Merge all windows into one
- Export/import all tabs to a JSON file (preserves window groupings and incognito/private state)
- Incognito/private browsing tab support with visibility toggle
- Search/filter across all tabs
- Click any tab to switch to it

## Prerequisites

- Node.js (for building and MCP server)

## Build

```bash
npm install
npm run build           # Chrome → .output/chrome-mv3/
npm run build:firefox   # Firefox → .output/firefox-mv2/
```

## Development

```bash
npm run dev             # Chrome with hot reload
npm run dev:firefox     # Firefox with hot reload
```

With Nix:

```bash
nix develop -c npx wxt -b firefox
```

## Install

### Chrome

1. Run `npm run build`
2. Go to `chrome://extensions/`
3. Enable **Developer mode**
4. Click **Load unpacked** → select `.output/chrome-mv3/`

### Firefox

1. Run `npm run build:firefox`
2. Go to `about:debugging#/runtime/this-firefox`
3. Click **Load Temporary Add-on** → select any file in `.output/firefox-mv2/`

### Incognito / Private Browsing

To manage incognito/private tabs, enable the extension in private mode:

- **Chrome**: `chrome://extensions/` → Tab Manager MCP → Details → Allow in Incognito
- **Firefox**: `about:addons` → Tab Manager MCP → Allow in Private Windows

## MCP Setup (optional)

Lets Claude list, search, and close your tabs.

```
Claude session --stdio--> tab-manager-mcp --unix socket--> tab-manager-native-host --native messaging--> extension
```

The browser starts the native host when the extension loads and stops it when the browser quits. The host listens on `$XDG_RUNTIME_DIR/tab-manager-mcp.sock` (mode 0600), and each Claude session's MCP server connects to it per tool call, so any number of sessions can use it at once. Web pages can't reach a unix socket, and the host only takes requests from the browser that started it.

1. Build: `cd mcp-server && npm install && npm run build`
2. Register the native host with the browser. For Firefox, write `~/.mozilla/native-messaging-hosts/tab_manager.json`:

   ```json
   {
     "name": "tab_manager",
     "description": "Tab Manager MCP native host",
     "path": "/absolute/path/to/mcp-server/dist/mcp-server/native-host.js",
     "type": "stdio",
     "allowed_extensions": ["tab-manager-mcp@jayf.engineer"]
   }
   ```

   For Chrome, put the same file in `~/.config/google-chrome/NativeMessagingHosts/` with `"allowed_origins": ["chrome-extension://<extension id>/"]` in place of `allowed_extensions`. `path` must be executable and have no arguments.
3. Register the MCP server: `claude mcp add -s user tab-manager -- node /absolute/path/to/mcp-server/dist/mcp-server/server.js`
4. Restart the browser, or reload the extension, so it starts the host.

The messages between the three pieces are typed in `utils/mcp-protocol.ts`, which all of them import.
