// Registers the native messaging host with the browsers, on Linux and macOS:
//   npm run install-host [-- --chrome-extension-id <id>]
// Writes a wrapper that runs native-host.js with this Node's absolute path (a
// browser started from the Dock or a desktop launcher has a minimal PATH, so
// `#!/usr/bin/env node` may not find Node), and a manifest pointing at it in
// each browser's per-user directory. Firefox always; Chrome and Chromium only
// with --chrome-extension-id, since their manifests must name the extension.

import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NATIVE_HOST_NAME } from '../utils/mcp-protocol.js';

const FIREFOX_EXTENSION_ID = 'tab-manager-mcp@jayf.engineer';

// Single-quotes a string for sh.
const shq = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export function manifestDirs(
  platform: NodeJS.Platform,
  home: string,
): { firefox: string[]; chrome: string[] } {
  if (platform === 'darwin') {
    const support = join(home, 'Library', 'Application Support');
    return {
      firefox: [join(support, 'Mozilla', 'NativeMessagingHosts')],
      chrome: [
        join(support, 'Google', 'Chrome', 'NativeMessagingHosts'),
        join(support, 'Chromium', 'NativeMessagingHosts'),
      ],
    };
  }
  if (platform === 'linux') {
    return {
      firefox: [join(home, '.mozilla', 'native-messaging-hosts')],
      chrome: [
        join(home, '.config', 'google-chrome', 'NativeMessagingHosts'),
        join(home, '.config', 'chromium', 'NativeMessagingHosts'),
      ],
    };
  }
  throw new Error(`install-host doesn't support ${platform} yet (Linux and macOS only).`);
}

function main(): void {
  const args = process.argv.slice(2);
  const i = args.indexOf('--chrome-extension-id');
  const chromeId = i >= 0 ? args[i + 1] : undefined;
  if (i >= 0 && !chromeId) throw new Error('--chrome-extension-id needs a value');

  const dirs = manifestDirs(process.platform, homedir());
  const here = dirname(fileURLToPath(import.meta.url));
  const wrapper = join(here, 'tab-manager-native-host');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec ${shq(process.execPath)} ${shq(join(here, 'native-host.js'))} "$@"\n`,
  );
  chmodSync(wrapper, 0o755);

  const base = {
    name: NATIVE_HOST_NAME,
    description: 'Tab Manager MCP native host',
    path: wrapper,
    type: 'stdio',
  };
  const write = (dir: string, manifest: object) => {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${NATIVE_HOST_NAME}.json`);
    writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`wrote ${file}`);
  };
  for (const dir of dirs.firefox)
    write(dir, { ...base, allowed_extensions: [FIREFOX_EXTENSION_ID] });
  if (chromeId) {
    for (const dir of dirs.chrome)
      write(dir, { ...base, allowed_origins: [`chrome-extension://${chromeId}/`] });
  }

  console.log(`\nRestart the browser (or reload the extension), then register the MCP server:`);
  console.log(
    `  claude mcp add -s user tab-manager -- ${shq(process.execPath)} ${shq(join(here, 'server.js'))}`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
