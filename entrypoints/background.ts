import { formatTab } from '@/utils/tab-helpers';
import {
  NATIVE_HOST_NAME,
  type DeviceTabsResult,
  type ExtensionToHost,
  type HostToExtension,
  type McpRequest,
  type McpResponse,
  type PageDeviceTabsRequest,
} from '@/utils/mcp-protocol';

const DEVICE_TABS_WAIT_MS = 10_000;
const NO_HOST =
  "Can't reach the Tab Manager native host, which reads synced tabs. Install it (README, \"MCP Setup\") and restart the browser.";

async function handle(msg: McpRequest): Promise<McpResponse> {
  try {
    if (msg.type === 'list_tabs') {
      const tabs = await browser.tabs.query({});
      const visible = msg.includeIncognito ? tabs : tabs.filter((t) => !t.incognito);
      return { id: msg.id, tabs: visible.map(formatTab) };
    }
    if (msg.type === 'close_tabs') {
      // One at a time, so a tab that's already gone doesn't stop the rest.
      const closed: number[] = [];
      const failed: { id: number; error: string }[] = [];
      for (const id of msg.tabIds) {
        try {
          await browser.tabs.remove(id);
          closed.push(id);
        } catch (err: unknown) {
          failed.push({ id, error: (err as Error).message });
        }
      }
      return { id: msg.id, success: true, closed, failed };
    }
    const tabs = await browser.tabs.query({});
    const q = msg.query.toLowerCase();
    const visible = msg.includeIncognito ? tabs : tabs.filter((t) => !t.incognito);
    const matches = visible.filter(
      (t) => (t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q),
    );
    return { id: msg.id, tabs: matches.map(formatTab) };
  } catch (err: unknown) {
    return { id: msg.id, error: (err as Error).message };
  }
}

export default defineBackground(() => {
  // The browser starts the native host (mcp-server/native-host.ts) and keeps it
  // running while this port is open. Claude sessions reach it over a unix
  // socket. If the host isn't installed the port disconnects at once, and the
  // alarm below tries again; that costs nothing.
  let port: Browser.runtime.Port | null = null;
  // The tabs page's device_tabs requests waiting for the host, by id.
  const waiting = new Map<string, (result: DeviceTabsResult) => void>();
  let nextId = 0;

  function connect(): Browser.runtime.Port {
    if (port) return port;
    const p = browser.runtime.connectNative(NATIVE_HOST_NAME);
    port = p;
    p.onMessage.addListener(async (raw: unknown) => {
      const msg = raw as HostToExtension;
      if (msg.type === 'device_tabs_result') {
        const { type: _, id, ...result } = msg;
        waiting.get(id)?.(result);
        waiting.delete(id);
        return;
      }
      const response: ExtensionToHost = await handle(msg);
      if (port === p) p.postMessage(response);
    });
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      for (const done of waiting.values()) done({ error: NO_HOST });
      waiting.clear();
    });
    return p;
  }

  function deviceTabs(): Promise<DeviceTabsResult> {
    return new Promise((resolve) => {
      const id = `page-${++nextId}`;
      const timer = setTimeout(() => {
        waiting.delete(id);
        resolve({ error: NO_HOST });
      }, DEVICE_TABS_WAIT_MS);
      waiting.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      try {
        const request: ExtensionToHost = { type: 'device_tabs', id };
        connect().postMessage(request);
      } catch {
        waiting.delete(id);
        clearTimeout(timer);
        resolve({ error: NO_HOST });
      }
    });
  }

  // sendResponse and `return true`, not a returned promise, which older Chrome
  // versions don't support.
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    if ((msg as PageDeviceTabsRequest)?.type !== 'device_tabs') return false;
    void deviceTabs().then(sendResponse);
    return true;
  });

  browser.alarms.create('native-host', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener(() => connect());

  const action = browser.action || browser.browserAction;
  action.onClicked.addListener(async () => {
    const managerUrl = browser.runtime.getURL('/tabs.html');
    const existing = await browser.tabs.query({ url: managerUrl });
    if (existing.length > 0) {
      browser.tabs.update(existing[0].id!, { active: true });
      browser.windows.update(existing[0].windowId!, { focused: true });
    } else {
      browser.tabs.create({ url: managerUrl });
    }
  });

  connect();
});
