// Which browsers Playwright can launch here, for the ts-audit skill: the installed Chrome and Edge, and Playwright's own
// Chromium, Firefox and WebKit builds (downloaded separately; this never downloads them). Prints one JSON object:
// { "chrome": true, "webkit": "the reason it couldn't", ... }.
import { chromium, firefox, webkit } from '@playwright/test';

const tries = {
  chrome: () => chromium.launch({ channel: 'chrome' }),
  msedge: () => chromium.launch({ channel: 'msedge' }),
  chromium: () => chromium.launch(),
  firefox: () => firefox.launch(),
  webkit: () => webkit.launch(),
};
const result = {};
for (const [name, launch] of Object.entries(tries)) {
  try {
    const browser = await Promise.race([launch(), new Promise((_, no) => setTimeout(() => no(new Error('it took more than 30 seconds to start')), 30000))]);
    await browser.close();
    result[name] = true;
  } catch (e) {
    result[name] = /Executable doesn't exist|install/i.test(e.message) ? 'not installed' : String(e.message).split('\n')[0].slice(0, 160);
  }
}
process.stdout.write(JSON.stringify(result) + '\n');
process.exit(0);
