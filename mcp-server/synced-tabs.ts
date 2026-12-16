// Reads the tabs of the user's other devices (a phone, another computer) from
// Firefox Sync's local copy, synced-tabs.db in the Firefox profile. No extension
// API exposes them (Firefox doesn't implement sessions.getDevices), but the
// native host runs as the user and can read the file.
//
// The file belongs to Mozilla's application-services "tabs" component
// (components/tabs/src/schema.rs and storage.rs): a `tabs` table with one row per
// device (guid, record JSON, last_modified = server time of the device's last
// upload, ms) and a `moz_meta` key/value table holding `last_sync_time` and
// `remote_clients` (the device names and types). It's Firefox's internal format,
// so it can change; when it does, this reports an error instead of tabs.
//
// Opened read-only while Firefox has it open: SQLite allows any number of readers
// alongside its one writer.

import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import type { DeviceTab, DeviceTabsResult, SyncedDevice } from '../utils/mcp-protocol.js';

// What the record JSON looks like (application-services sync/record.rs, camelCase).
interface TabsRecord {
  id: string;
  clientName?: string;
  tabs?: { title?: string; urlHistory?: string[]; lastUsed?: number }[];
}

interface RemoteClient {
  fxa_device_id?: string | null;
  device_name?: string;
  device_type?: string;
}

// Firefox sets last_sync_time to this (2100-01-01) while a quick write is pending.
const FAR_FUTURE_MS = 4_102_405_200_000;

// The profile of the Firefox that started this host. On Linux, its open files
// say which profile it runs: places.sqlite is open for the whole session.
function profileOfParent(): string | null {
  if (process.platform !== 'linux') return null;
  let pid = process.ppid;
  // The browser may start the host through a wrapper, so look a few levels up.
  for (let depth = 0; depth < 4 && pid > 1; depth++) {
    try {
      for (const fd of readdirSync(`/proc/${pid}/fd`)) {
        let target: string;
        try {
          target = readlinkSync(`/proc/${pid}/fd/${fd}`);
        } catch {
          continue;
        }
        if (target.endsWith('/places.sqlite')) return dirname(target);
      }
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // pid (comm) state ppid ...; comm can hold spaces, so split after the last ')'.
      pid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
    } catch {
      return null;
    }
  }
  return null;
}

// The default profile from profiles.ini: the [Install...] section's Default (what
// the installed Firefox actually opens), else the [Profile...] marked Default=1.
function defaultProfileFromIni(): string | null {
  const roots =
    process.platform === 'darwin'
      ? [join(homedir(), 'Library/Application Support/Firefox')]
      : [join(homedir(), '.mozilla/firefox'), join(homedir(), '.config/mozilla/firefox')];
  for (const root of roots) {
    let ini: string;
    try {
      ini = readFileSync(join(root, 'profiles.ini'), 'utf8');
    } catch {
      continue;
    }
    const sections: { name: string; keys: Record<string, string> }[] = [];
    for (const raw of ini.split('\n')) {
      const line = raw.trim();
      const header = /^\[(.+)\]$/.exec(line);
      if (header) sections.push({ name: header[1], keys: {} });
      else if (sections.length && line.includes('=')) {
        const eq = line.indexOf('=');
        sections[sections.length - 1].keys[line.slice(0, eq)] = line.slice(eq + 1);
      }
    }
    const resolve = (path: string, relative = true) =>
      relative && !isAbsolute(path) ? join(root, path) : path;
    const install = sections.find((s) => s.name.startsWith('Install') && s.keys.Default);
    if (install) return resolve(install.keys.Default);
    const profile = sections.find((s) => s.name.startsWith('Profile') && s.keys.Default === '1');
    if (profile?.keys.Path) return resolve(profile.keys.Path, profile.keys.IsRelative !== '0');
  }
  return null;
}

export function firefoxProfileDir(): string | null {
  return process.env.TAB_MANAGER_FIREFOX_PROFILE || profileOfParent() || defaultProfileFromIni();
}

export async function readDeviceTabs(profileDir = firefoxProfileDir()): Promise<DeviceTabsResult> {
  if (!profileDir) return { error: "Couldn't find the Firefox profile." };
  const path = join(profileDir, 'synced-tabs.db');
  if (!existsSync(path)) {
    return {
      error:
        'No synced tabs yet. Sign in to Firefox Sync with "Open tabs" ticked; they appear after the first sync.',
    };
  }
  // Loaded here, not at the top: node:sqlite prints an experimental-feature
  // warning when loaded, and only this request needs it.
  const { DatabaseSync } = await import('node:sqlite');
  let db: InstanceType<typeof DatabaseSync> | undefined;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const meta = new Map<string, unknown>();
    for (const row of db.prepare('SELECT key, value FROM moz_meta').all()) {
      meta.set(String(row.key), row.value);
    }
    const lastSync = Number(meta.get('last_sync_time') ?? NaN);
    const clientsJson = meta.get('remote_clients');
    const clients: Record<string, RemoteClient> | null =
      typeof clientsJson === 'string' ? JSON.parse(clientsJson) : null;

    const devices: SyncedDevice[] = [];
    for (const row of db.prepare('SELECT record, last_modified FROM tabs').all()) {
      const record = JSON.parse(String(row.record)) as TabsRecord;
      const client = clients?.[record.id];
      // Firefox drops tabs of devices it doesn't know (application-services#5199);
      // so does this, so the list matches its Synced Tabs sidebar.
      if (clients && !client) continue;
      const tabs: DeviceTab[] = [];
      for (const t of record.tabs ?? []) {
        // urlHistory[0] is the page the tab shows now.
        const url = t.urlHistory?.[0];
        if (!url) continue;
        // lastUsed is in seconds in the record.
        tabs.push({ title: t.title ?? '', url, lastUsed: (t.lastUsed ?? 0) * 1000 });
      }
      devices.push({
        id: client?.fxa_device_id || record.id,
        name: client?.device_name || record.clientName || 'Unknown device',
        deviceType: typeof client?.device_type === 'string' ? client.device_type : '',
        lastSynced: Number(row.last_modified),
        tabs,
      });
    }
    devices.sort((a, b) => b.lastSynced - a.lastSynced);
    return {
      devices,
      lastDownloaded:
        Number.isFinite(lastSync) && lastSync > 0 && lastSync < FAR_FUTURE_MS ? lastSync : null,
    };
  } catch (err) {
    return { error: `Couldn't read ${path}: ${(err as Error).message}` };
  } finally {
    db?.close();
  }
}
