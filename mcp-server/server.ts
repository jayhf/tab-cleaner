#!/usr/bin/env node
// MCP server that lets Claude list, search and close browser tabs. Each Claude
// session runs its own copy; every tool call opens the native host's unix
// socket (see native-host.ts), sends one JSON line and reads one back.

import { connect } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { FormattedTab, McpRequestBody, McpResponse } from '../utils/mcp-protocol.js';
import { socketPath } from './socket-path.js';

const RESPONSE_WAIT_MS = 15_000;
let requestId = 0;

function request(body: McpRequestBody): Promise<McpResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath());
    let buf = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('The browser extension did not answer in time'));
    }, RESPONSE_WAIT_MS);
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(JSON.stringify({ ...body, id: String(++requestId) }) + '\n');
    });
    socket.on('data', (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      clearTimeout(timer);
      socket.end();
      try {
        resolve(JSON.parse(buf.slice(0, nl)) as McpResponse);
      } catch (err) {
        reject(err as Error);
      }
    });
    socket.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
          ? new Error(
              "Can't reach the browser: Firefox isn't running, or the Tab Manager extension or its native messaging host isn't installed.",
            )
          : err,
      );
    });
  });
}

// favIconUrl is often a large data: URL, useless to Claude, so it's dropped.
function tabsOf(msg: McpResponse): Omit<FormattedTab, 'favIconUrl'>[] {
  if ('error' in msg) throw new Error(msg.error);
  if (!('tabs' in msg)) throw new Error('Unexpected reply from the extension');
  return msg.tabs.map(({ favIconUrl: _, ...tab }) => tab);
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

const server = new McpServer({ name: 'tab-manager', version: '2.0.0' });

server.tool(
  'list_tabs',
  "List all open tabs in Jay's browser with their IDs, window IDs, titles, URLs, pinned state and last accessed times (ms since epoch)",
  { includeIncognito: z.boolean().optional().describe('Include private/incognito tabs') },
  async ({ includeIncognito }) =>
    text(JSON.stringify(tabsOf(await request({ type: 'list_tabs', includeIncognito })), null, 1)),
);

server.tool(
  'search_tabs',
  'Search open browser tabs by title or URL (case-insensitive substring)',
  {
    query: z.string().describe('Text to match against tab titles and URLs'),
    includeIncognito: z.boolean().optional().describe('Include private/incognito tabs'),
  },
  async ({ query, includeIncognito }) =>
    text(
      JSON.stringify(
        tabsOf(await request({ type: 'search_tabs', query, includeIncognito })),
        null,
        1,
      ),
    ),
);

server.tool(
  'close_tabs',
  'Close browser tabs by their IDs (from list_tabs or search_tabs)',
  { tabIds: z.array(z.number()).describe('Tab IDs to close') },
  async ({ tabIds }) => {
    const msg = await request({ type: 'close_tabs', tabIds });
    if ('error' in msg) throw new Error(msg.error);
    if (!('closed' in msg)) throw new Error('Unexpected reply from the extension');
    const failed = msg.failed.map((f) => `${f.id} (${f.error})`).join(', ');
    return text(
      `Closed ${msg.closed.length} tab(s)` + (failed ? `; couldn't close ${failed}` : ''),
    );
  },
);

await server.connect(new StdioServerTransport());
