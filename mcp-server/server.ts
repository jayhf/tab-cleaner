#!/usr/bin/env node
// MCP server that lets Claude list, search and close browser tabs through the
// Tab Manager extension.
//
// Every Claude session starts its own copy of this server, but the extension
// talks to whichever process holds MCP_PORT. So a copy only holds the port
// while it has work: it binds on the first tool call, waits for the extension
// to connect (the extension checks every 30 s), and lets go after IDLE_MS
// without calls. A copy that finds the port taken retries until the holder
// lets go.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import {
  MCP_PORT,
  type FormattedTab,
  type McpRequestBody,
  type McpResponse,
} from '../utils/mcp-protocol.js';

const IDLE_MS = 10_000;
const PORT_WAIT_MS = 120_000;
const EXTENSION_WAIT_MS = 45_000;
const RESPONSE_WAIT_MS = 10_000;

interface Pending {
  resolve: (msg: McpResponse) => void;
  reject: (err: Error) => void;
}

let wss: WebSocketServer | null = null;
let extension: WebSocket | null = null;
let extensionWaiters: (() => void)[] = [];
let binding: Promise<WebSocketServer> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let inFlight = 0;
const pending = new Map<string, Pending>();
let requestId = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function listenOnce(): Promise<WebSocketServer> {
  return new Promise((resolve, reject) => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: MCP_PORT });
    server.once('listening', () => resolve(server));
    server.once('error', reject);
  });
}

async function bindPort(): Promise<WebSocketServer> {
  const deadline = Date.now() + PORT_WAIT_MS;
  for (;;) {
    try {
      return await listenOnce();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() > deadline) {
        throw new Error(
          `Couldn't take port ${MCP_PORT}: ${(err as Error).message}. Another Claude session may be using the tab tools; try again shortly.`,
        );
      }
      await sleep(1000);
    }
  }
}

function release(): void {
  for (const p of pending.values()) p.reject(new Error('Tab manager released the port'));
  pending.clear();
  extension?.close();
  extension = null;
  wss?.close();
  wss = null;
}

async function ensureExtension(): Promise<WebSocket> {
  if (!wss) {
    // Parallel calls share one bind instead of racing their own process.
    binding ??= bindPort().finally(() => {
      binding = null;
    });
    const server = await binding;
    if (wss !== server) {
      server.on('error', () => release());
      server.on('connection', (socket) => {
        extension = socket;
        socket.on('message', (data) => {
          const msg = JSON.parse(data.toString()) as McpResponse;
          const p = pending.get(msg.id);
          if (p) {
            pending.delete(msg.id);
            p.resolve(msg);
          }
        });
        socket.on('close', () => {
          if (extension === socket) extension = null;
        });
        const waiters = extensionWaiters;
        extensionWaiters = [];
        for (const w of waiters) w();
      });
      wss = server;
    }
  }
  if (extension && extension.readyState === extension.OPEN) return extension;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      extensionWaiters = extensionWaiters.filter((w) => w !== done);
      reject(
        new Error(
          'The Tab Manager extension did not connect. Make sure it is installed and enabled in the browser.',
        ),
      );
    }, EXTENSION_WAIT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    extensionWaiters.push(done);
  });
  if (!extension) throw new Error('The Tab Manager extension disconnected');
  return extension;
}

async function request(body: McpRequestBody): Promise<McpResponse> {
  if (idleTimer) clearTimeout(idleTimer);
  inFlight++;
  try {
    const socket = await ensureExtension();
    const id = String(++requestId);
    return await new Promise<McpResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ ...body, id }));
      setTimeout(() => {
        if (pending.delete(id)) reject(new Error('The extension did not answer in time'));
      }, RESPONSE_WAIT_MS);
    });
  } finally {
    if (--inFlight === 0) idleTimer = setTimeout(release, IDLE_MS);
  }
}

// favIconUrl is often a large data: URL, useless to Claude, so it's dropped.
function tabsOf(msg: McpResponse): Omit<FormattedTab, 'favIconUrl'>[] {
  if ('error' in msg) throw new Error(msg.error);
  if (!('tabs' in msg)) throw new Error('Unexpected reply from the extension');
  return msg.tabs.map(({ favIconUrl: _, ...tab }) => tab);
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });

const server = new McpServer({ name: 'tab-manager', version: '1.1.0' });

server.tool(
  'list_tabs',
  "List all open tabs in Jay's browser with their IDs, window IDs, titles, URLs, pinned state and last accessed times (ms since epoch)",
  {
    includeIncognito: z.boolean().optional().describe('Include private/incognito tabs'),
  },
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
    const failed = (msg.failed ?? []).map((f) => `${f.id} (${f.error})`).join(', ');
    return text(
      `Closed ${msg.closed.length} tab(s)` + (failed ? `; couldn't close ${failed}` : ''),
    );
  },
);

await server.connect(new StdioServerTransport());
