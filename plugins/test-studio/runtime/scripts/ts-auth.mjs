// The sign-in window: opens the app in a headed browser window. The developer signs in however the app asks (Entra ID, IU Login
// or its own form) and closes the window. The session (Playwright's storage state) is saved as pages load and once
// more when the last page closes, so closing the window keeps the signed-in state.
//
//   node ts-auth.mjs --url=<base URL> --out=<session file> [--channel=chrome|msedge]
//
// Prints one line of JSON: { saved, url, cookies } (url: where the last page was).
import { chromium } from '@playwright/test';
import { renameSync, writeFileSync } from 'node:fs';

const arg = name => process.argv.find(x => x.startsWith(`--${name}=`))?.slice(name.length + 3);
const url = arg('url');
const out = arg('out');
const channel = arg('channel') || 'chrome';
if (!url || !out) { console.error('Usage: node ts-auth.mjs --url=<base URL> --out=<file>'); process.exit(2); }

const browser = await chromium.launch({ headless: false, channel });
const context = await browser.newContext({ viewport: null });
let lastUrl = url;
let saved = false;
let cookies = 0;
// Each origin's localStorage as last read from an open page: the app's is kept while the browser is at the IdP.
const origins = new Map();

// The session in Playwright's storage-state format, read without context.storageState(): for an origin with no open
// page, that opens a page to read it, which in this window took focus from the sign-in page every time it saved.
async function save() {
  try {
    for (const page of context.pages()) {
      const read = await page.evaluate(() => ({ origin: location.origin, localStorage: Object.entries(localStorage).map(([name, value]) => ({ name, value })) })).catch(() => null);
      if (read && read.origin.startsWith('http')) origins.set(read.origin, read.localStorage);
    }
    const state = { cookies: await context.cookies(), origins: [...origins].filter(([, items]) => items.length).map(([origin, localStorage]) => ({ origin, localStorage })) };
    const temp = `${out}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(state));
    renameSync(temp, out);
    saved = true;
    cookies = state.cookies.length;
  } catch { /* the context is closing */ }
}

const closed = new Promise(resolve => {
  browser.on('disconnected', resolve);
  context.on('page', page => {
    page.on('load', () => { lastUrl = page.url(); save(); });
    page.on('close', async () => { if (context.pages().length === 0) { await save(); resolve(); } });
  });
});

const page = await context.newPage();
await page.goto(url).catch(() => { /* the app shows its own error; the developer can still navigate */ });
const timer = setInterval(save, 2000);
await closed;
clearInterval(timer);
await browser.close().catch(() => {});
process.stdout.write(JSON.stringify({ saved, url: lastUrl, cookies }) + '\n');
