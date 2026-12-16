#!/usr/bin/env node
// Native messaging host for the Tab Manager extension. The browser starts it
// when the extension calls runtime.connectNative and stops it (closes stdin)
// when the browser quits. It relays requests from any number of MCP servers,
// one per Claude session, that connect to a unix socket, to the extension.
// device_tabs requests, from either side, it answers itself (synced-tabs.ts).
//
// stdin/stdout carry the browser's framing (uint32 length, little-endian, then
// JSON), so nothing else may be written to stdout; logs go to stderr, which the
// browser shows in its console.

import { chmodSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type {
  ExtensionToHost,
  HostToExtension,
  McpResponse,
  SocketRequest,
  SocketResponse,
} from '../utils/mcp-protocol.js';
import { socketPath } from './socket-path.js';
import { readDeviceTabs } from './synced-tabs.js';

const path = socketPath();
const log = (msg: string) => process.stderr.write(`tab-manager native host: ${msg}\n`);

function sendToExtension(msg: HostToExtension): void {
  const body = Buffer.from(JSON.stringify(msg));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([header, body]));
}

// Requests in flight, by the id sent to the extension. Each client numbers its
// own requests, so they're renumbered here and mapped back on reply.
const pending = new Map<string, { client: Socket; clientId: string }>();
let nextId = 0;

function onExtensionMessage(msg: ExtensionToHost): void {
  if ('type' in msg) {
    void readDeviceTabs().then((result) =>
      sendToExtension({ ...result, type: 'device_tabs_result', id: msg.id }),
    );
    return;
  }
  onExtensionResponse(msg);
}

function onExtensionResponse(msg: McpResponse): void {
  const p = pending.get(msg.id);
  if (!p) return;
  pending.delete(msg.id);
  if (!p.client.destroyed) p.client.write(JSON.stringify({ ...msg, id: p.clientId }) + '\n');
}

let input = Buffer.alloc(0);
process.stdin.on('data', (chunk: Buffer) => {
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const len = input.readUInt32LE(0);
    if (input.length < 4 + len) break;
    const body = input.subarray(4, 4 + len).toString();
    input = input.subarray(4 + len);
    try {
      onExtensionMessage(JSON.parse(body) as ExtensionToHost);
    } catch (err) {
      log(`bad message from extension: ${(err as Error).message}`);
    }
  }
});

const server = createServer((client) => {
  let buf = '';
  const reply = (msg: SocketResponse) => {
    if (!client.destroyed) client.write(JSON.stringify(msg) + '\n');
  };
  client.setEncoding('utf8');
  client.on('data', (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        const req = JSON.parse(line) as SocketRequest;
        if (req.type === 'device_tabs') {
          void readDeviceTabs().then((result) =>
            reply({ ...result, type: 'device_tabs_result', id: req.id }),
          );
          continue;
        }
        const id = String(++nextId);
        pending.set(id, { client, clientId: req.id });
        sendToExtension({ ...req, id });
      } catch (err) {
        log(`bad request from client: ${(err as Error).message}`);
      }
    }
  });
  client.on('error', () => {});
  client.on('close', () => {
    for (const [id, p] of pending) if (p.client === client) pending.delete(id);
  });
});

// A socket left by a host that didn't exit cleanly, or by an older browser
// session, is replaced: the newest browser wins.
mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
try {
  unlinkSync(path);
} catch {}
let ino = 0;
server.listen(path, () => {
  chmodSync(path, 0o600);
  ino = statSync(path).ino;
});
server.on('error', (err) => {
  log(`can't listen on ${path}: ${err.message}`);
  process.exit(1);
});

function shutdown(): void {
  server.close();
  try {
    // Only remove the socket if a newer host hasn't replaced it.
    if (statSync(path).ino === ino) unlinkSync(path);
  } catch {}
  process.exit(0);
}
process.stdin.on('end', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
