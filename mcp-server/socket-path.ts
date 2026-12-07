import { existsSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

// Where the native host listens and the MCP servers connect. The browser and
// each Claude session must compute the same path even though they start with
// different environments (a Dock-launched Firefox, a terminal, ssh), so it
// leans on fixed per-user locations rather than variables that may be unset.
export function socketPath(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') {
    // ~/Library is private to the user (0700). Socket paths are capped at 104
    // bytes on macOS, which this stays well under.
    return join(homedir(), 'Library', 'Caches', 'tab-manager-mcp.sock');
  }
  // XDG_RUNTIME_DIR (/run/user/<uid>) is private to the user (0700).
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${userInfo().uid}`;
  if (existsSync(runtime)) return join(runtime, 'tab-manager-mcp.sock');
  return join(tmpdir(), `tab-manager-mcp-${userInfo().uid}.sock`);
}
