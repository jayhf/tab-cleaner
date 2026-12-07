import { formatTab } from '@/utils/tab-helpers';
import { NATIVE_HOST_NAME, type McpRequest, type McpResponse } from '@/utils/mcp-protocol';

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

  function connect() {
    if (port) return;
    const p = browser.runtime.connectNative(NATIVE_HOST_NAME);
    port = p;
    p.onMessage.addListener(async (msg: unknown) => {
      const response = await handle(msg as McpRequest);
      if (port === p) p.postMessage(response);
    });
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
    });
  }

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
