import { formatTab } from '@/utils/tab-helpers';
import { MCP_PORT, type McpRequest, type McpResponse } from '@/utils/mcp-protocol';

const PROBE_INTERVAL_MS = 2000;

export default defineBackground(() => {
  let ws: WebSocket | null = null;
  let probing = false;

  // An MCP server only listens while a Claude session is using the tab tools,
  // and different sessions take turns on the port, so look for one often.
  async function checkAndConnect() {
    if (ws || probing) return;
    probing = true;
    try {
      await fetch(`http://localhost:${MCP_PORT}`, { mode: 'no-cors' });
    } catch {
      return;
    } finally {
      probing = false;
    }
    if (ws) return;
    try {
      ws = new WebSocket(`ws://localhost:${MCP_PORT}`);
      ws.onmessage = async (event) => {
        const msg = JSON.parse(event.data) as McpRequest;
        let response: McpResponse | undefined;
        try {
          if (msg.type === 'list_tabs') {
            const tabs = await browser.tabs.query({});
            const visible = msg.includeIncognito ? tabs : tabs.filter((t) => !t.incognito);
            response = { id: msg.id, tabs: visible.map(formatTab) };
          } else if (msg.type === 'close_tabs') {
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
            response = { id: msg.id, success: true, closed, failed };
          } else if (msg.type === 'search_tabs') {
            const tabs = await browser.tabs.query({});
            const q = msg.query.toLowerCase();
            const visible = msg.includeIncognito ? tabs : tabs.filter((t) => !t.incognito);
            const matches = visible.filter(
              (t) =>
                (t.title || '').toLowerCase().includes(q) ||
                (t.url || '').toLowerCase().includes(q),
            );
            response = { id: msg.id, tabs: matches.map(formatTab) };
          }
        } catch (err: unknown) {
          response = { id: msg.id, error: (err as Error).message };
        }
        if (response && ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(response));
        }
      };
      ws.onclose = () => {
        ws = null;
      };
      ws.onerror = () => {
        ws = null;
      };
    } catch {
      ws = null;
    }
  }

  setInterval(checkAndConnect, PROBE_INTERVAL_MS);
  // Wakes a suspended Chrome service worker, where setInterval stops.
  browser.alarms.create('keepalive', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener(() => checkAndConnect());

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

  checkAndConnect();
});
