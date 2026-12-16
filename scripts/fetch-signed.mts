// Downloads the newest Firefox build that AMO has signed, if it's newer than
// the one on the GitHub release. Run by .github/workflows/publish-signed.yml;
// the release workflow only uploads, since AMO approval can take hours.
//
//   AMO_API_KEY=… AMO_API_SECRET=… [WAIT_MINUTES=30] node scripts/fetch-signed.mts <published version or "">
//
// WAIT_MINUTES: while AMO's newest version is still awaiting review, check again
// every minute for up to this long. The release workflow starts this with 30
// right after uploading, since approval usually takes minutes; the schedule
// (which GitHub runs only once or twice a day) catches slower approvals.
//
// Writes tab-cleaner-firefox.xpi and firefox-version.txt, and sets the
// `version` step output, when there's something new; otherwise writes nothing.

import { createHmac, randomUUID } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

const ADDON_ID = 'tab-manager-mcp@jayf.engineer';
const API = 'https://addons.mozilla.org/api/v5/addons/';

interface AmoVersion {
  version: string;
  channel: string;
  file: { status: string; url: string } | null;
}

interface AmoVersionList {
  results: AmoVersion[];
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

// AMO allows at most 5 minutes between iat and exp. 60 s leaves room for clock
// skew between the runner and AMO (web-ext uses exactly 300 s, which AMO can
// reject as "too long": jay-infra#78). A fresh token per request.
function authHeader(): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({ iss: env('AMO_API_KEY'), jti: randomUUID(), iat: now, exp: now + 60 }),
  );
  const sig = createHmac('sha256', env('AMO_API_SECRET'))
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `JWT ${header}.${payload}.${sig}`;
}

async function get(url: string): Promise<Response> {
  const res = await fetch(url, { headers: { Authorization: authHeader() } });
  if (!res.ok) throw new Error(`GET ${url}: ${res.status} ${await res.text()}`);
  return res;
}

async function versions(): Promise<AmoVersionList> {
  return (await (
    await get(`${API}addon/${encodeURIComponent(ADDON_ID)}/versions/?filter=all_with_unlisted`)
  ).json()) as AmoVersionList;
}

async function main(): Promise<void> {
  const published = process.argv[2] ?? '';
  const deadline = Date.now() + Number(process.env.WAIT_MINUTES || 0) * 60_000;
  let list = await versions();
  while (list.results[0]?.file?.status !== 'public' && Date.now() < deadline) {
    console.log(`waiting for AMO to sign ${list.results[0]?.version ?? 'the newest version'}`);
    await new Promise((resolve) => setTimeout(resolve, 60_000));
    list = await versions();
  }

  // Newest first. Versions still awaiting review have file.status "unreviewed".
  const signed = list.results.find((v) => v.file?.status === 'public');
  const pending = list.results.filter((v) => v.file?.status !== 'public').map((v) => v.version);
  console.log(`newest signed: ${signed?.version ?? 'none'}; published: ${published || 'none'}`);
  if (pending.length) console.log(`not yet signed: ${pending.join(', ')}`);
  if (!signed?.file || signed.version === published) return;

  const xpi = Buffer.from(await (await get(signed.file.url)).arrayBuffer());
  writeFileSync('tab-cleaner-firefox.xpi', xpi);
  writeFileSync('firefox-version.txt', signed.version + '\n');
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `version=${signed.version}\n`);
  console.log(`downloaded ${signed.version} (${xpi.length} bytes)`);
}

main().catch((err: unknown) => {
  console.error((err as Error).message);
  process.exit(1);
});
