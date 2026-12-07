import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';

// Where the native host listens and the MCP servers connect. XDG_RUNTIME_DIR
// is private to the user (0700); the tmpdir fallback carries the uid and the
// socket itself is 0600.
export function socketPath(): string {
  const dir = process.env.XDG_RUNTIME_DIR;
  return dir
    ? join(dir, 'tab-manager-mcp.sock')
    : join(tmpdir(), `tab-manager-mcp-${userInfo().uid}.sock`);
}
