// "From Device": open the tabs of another device (Jay's phone) on this
// computer. The tabs come from Firefox Sync's local copy, which the native host
// reads (mcp-server/synced-tabs.ts); the background script relays the request.
// Closing them on the device stays on the device: nothing here can do that.

import type {
  DeviceTab,
  DeviceTabsResult,
  PageDeviceTabsRequest,
  SyncedDevice,
} from '@/utils/mcp-protocol';
import { formatTime } from '@/utils/tab-helpers';

// A device whose tabs are older than this gets a warning: the list may be stale.
const STALE_MS = 60 * 60 * 1000;

const isFirefox = navigator.userAgent.includes('Firefox');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

function hostname(url: string): string {
  try {
    return new URL(url).hostname || url.split(':')[0];
  } catch {
    return 'other';
  }
}

// What counts as the same page: phone tabs are often the mobile site
// (m.youtube.com) of a page open here as www.youtube.com, or differ only by an
// #anchor.
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m|mobile)\./, '');
    return `${u.protocol}//${host}${u.port ? ':' + u.port : ''}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

async function pagesOpenHere(): Promise<Set<string>> {
  return new Set((await browser.tabs.query({})).map((t) => pageKey(t.url ?? '')));
}

function syncedText(device: SyncedDevice): string {
  return `synced ${formatTime(device.lastSynced)}`;
}

// Opens the tabs in a new window. In Firefox they open unloaded (discarded), so
// a hundred phone tabs don't all load at once; each loads when it's clicked.
async function openInNewWindow(tabs: DeviceTab[]): Promise<{ opened: number; failed: string[] }> {
  const win = await browser.windows.create({});
  const blank = win?.tabs?.[0];
  let opened = 0;
  const failed: string[] = [];
  for (const tab of tabs) {
    try {
      await browser.tabs.create({
        windowId: win!.id!,
        url: tab.url,
        active: false,
        // Firefox only; Chrome rejects these properties.
        ...(isFirefox ? { discarded: true, title: tab.title || undefined } : {}),
      } as Browser.tabs.CreateProperties);
      opened++;
    } catch {
      // about: pages and other URLs an extension may not open.
      failed.push(tab.url);
    }
  }
  if (opened > 0 && blank?.id != null) await browser.tabs.remove(blank.id);
  return { opened, failed };
}

export function initDevicePanel(onOpened: () => void): void {
  const button = document.getElementById('device-btn')!;
  const panel = document.getElementById('device-panel')!;
  const title = document.getElementById('device-title')!;
  const back = document.getElementById('device-back')!;
  const body = document.getElementById('device-body')!;

  function note(text: string): void {
    body.replaceChildren(el('div', 'device-note', text));
  }

  async function showDevices(): Promise<void> {
    title.textContent = 'Import from device';
    back.style.display = 'none';
    note('Reading synced tabs\u2026');
    const request: PageDeviceTabsRequest = { type: 'device_tabs' };
    let result: DeviceTabsResult;
    try {
      result = (await browser.runtime.sendMessage(request)) as DeviceTabsResult;
    } catch (err) {
      result = { error: (err as Error).message };
    }
    if ('error' in result) return note(result.error);
    const devices = result.devices;
    if (devices.length === 0) {
      return note('Firefox Sync has no tabs from other devices yet.');
    }
    body.replaceChildren();
    for (const device of devices) {
      const row = el('div', 'device-row');
      if (Date.now() - device.lastSynced > STALE_MS) {
        row.classList.add('device-stale');
        row.title = 'This list may be out of date: open Firefox on the device to sync it.';
      }
      row.append(
        el('span', 'device-name', device.name),
        el(
          'span',
          'device-meta',
          `${device.tabs.length} tab${device.tabs.length === 1 ? '' : 's'} \u00b7 ${syncedText(device)}`,
        ),
      );
      row.addEventListener('click', () => showDevice(device));
      body.append(row);
    }
  }

  async function showDevice(device: SyncedDevice): Promise<void> {
    title.textContent = device.name;
    back.style.display = '';
    const openHere = await pagesOpenHere();

    // Tabs already open here, and repeats within the device's own list, start
    // unticked with a badge, and "New" leaves them out, so importing doesn't make
    // duplicates unless they're ticked by hand or with "All".
    const checkboxes: { tab: DeviceTab; box: HTMLInputElement }[] = [];
    const flagged = new Set<HTMLInputElement>();
    const flag = (box: HTMLInputElement, badge: string) => {
      box.checked = false;
      flagged.add(box);
      const row = box.closest('label');
      row?.classList.add('device-tab-open');
      // Read by the badge's CSS (content: attr(data-badge)) on the title itself.
      row?.querySelector('.tab-title')?.setAttribute('data-badge', badge);
    };
    const openBtn = el('button', 'cleanup-btn');
    const updateOpenBtn = () => {
      const n = checkboxes.filter((c) => c.box.checked).length;
      openBtn.textContent = `Open ${n} in new window`;
      openBtn.disabled = n === 0;
    };

    const alreadyOpen = device.tabs.filter((t) => openHere.has(pageKey(t.url))).length;
    const summary = el(
      'span',
      'device-summary',
      `${device.tabs.length} tabs \u00b7 ${syncedText(device)}` +
        (alreadyOpen ? ` \u00b7 ${alreadyOpen} already open here` : ''),
    );
    if (Date.now() - device.lastSynced > STALE_MS) {
      summary.classList.add('device-stale');
      summary.title = 'This list may be out of date: open Firefox on the device to sync it.';
    }

    const selectNew = el('button', 'device-small-btn', 'New');
    selectNew.title = 'Tick the tabs not already open here (the default)';
    const selectAll = el('button', 'device-small-btn', 'All');
    selectAll.title = 'Tick every tab, including ones already open here and duplicates';
    const selectNone = el('button', 'device-small-btn', 'None');
    selectNew.addEventListener('click', () => {
      for (const c of checkboxes) c.box.checked = !flagged.has(c.box);
      updateOpenBtn();
    });
    selectAll.addEventListener('click', () => {
      for (const c of checkboxes) c.box.checked = true;
      updateOpenBtn();
    });
    selectNone.addEventListener('click', () => {
      for (const c of checkboxes) c.box.checked = false;
      updateOpenBtn();
    });
    const controls = el('div', 'group-buttons');
    controls.append(selectNew, selectAll, selectNone, openBtn);
    const toolbar = el('div', 'device-toolbar');
    toolbar.append(summary, controls);

    const result = el('div', 'device-result');
    result.style.display = 'none';

    // Grouped by site like the main list, most recently used first.
    const groups = new Map<string, DeviceTab[]>();
    for (const tab of device.tabs) {
      const host = hostname(tab.url);
      if (!groups.has(host)) groups.set(host, []);
      groups.get(host)!.push(tab);
    }
    const list = el('div', '');
    const listed = new Set<string>();
    for (const host of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
      const tabs = groups.get(host)!.sort((a, b) => b.lastUsed - a.lastUsed);
      list.append(el('div', 'device-group-header', `${host} (${tabs.length})`));
      for (const tab of tabs) {
        const row = el('label', 'tab device-tab');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = true;
        box.addEventListener('change', updateOpenBtn);
        checkboxes.push({ tab, box });

        const info = el('div', 'tab-info');
        info.append(el('div', 'tab-title', tab.title || 'Untitled'), el('div', 'tab-url', tab.url));
        row.append(box, info);
        const key = pageKey(tab.url);
        if (openHere.has(key)) flag(box, 'open here');
        else if (listed.has(key)) flag(box, 'duplicate');
        listed.add(key);
        if (tab.lastUsed) row.append(el('div', 'tab-time', formatTime(tab.lastUsed)));
        list.append(row);
      }
    }

    openBtn.addEventListener('click', async () => {
      // A tab may have been opened here since the list was drawn: those are left
      // out, unless they were already flagged and ticked by hand anyway.
      const nowOpen = await pagesOpenHere();
      const chosen = checkboxes.filter((c) => c.box.checked);
      const already = chosen.filter(
        (c) => !flagged.has(c.box) && nowOpen.has(pageKey(c.tab.url)),
      );
      for (const c of already) flag(c.box, 'open here');
      const toOpen = chosen.filter((c) => !already.includes(c));
      openBtn.disabled = true;
      openBtn.textContent = `Opening ${toOpen.length}\u2026`;
      const { opened, failed } =
        toOpen.length > 0
          ? await openInNewWindow(toOpen.map((c) => c.tab))
          : { opened: 0, failed: [] as string[] };
      result.style.display = '';
      result.classList.toggle('device-result-partial', failed.length > 0);
      result.textContent =
        `Opened ${opened} of ${toOpen.length}.` +
        (already.length ? ` ${already.length} were already open here.` : '') +
        (failed.length
          ? ` Couldn't open ${failed.length}:\n${failed.join('\n')}`
          : ` Safe to close them on ${device.name}.`);
      for (const c of toOpen) {
        if (!failed.includes(c.tab.url)) flag(c.box, 'open here');
      }
      updateOpenBtn();
      onOpened();
    });

    updateOpenBtn();
    body.replaceChildren(toolbar, result, list);
  }

  back.addEventListener('click', () => void showDevices());
  button.addEventListener('click', () => {
    const show = panel.style.display === 'none';
    panel.style.display = show ? '' : 'none';
    if (show) void showDevices();
  });
}
