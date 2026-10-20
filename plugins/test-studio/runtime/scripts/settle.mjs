// Waits for a page to render after a navigation, so a client-rendered page (Blazor WebAssembly, SPAs) is read after it
// renders rather than while it's still the empty shell navigation returns. Not networkidle: apps that poll or hold
// connections open never go idle, so that always ran to its cap.

// The wait discovery, the observer and the recorder use; it sees the tab's requests. A page has settled when all hold:
//   - no fetch/XHR in flight (app files loading, data for a table), counting only requests under 5 s old, so a long
//     poll or a stream that never ends doesn't hold it forever;
//   - the page shows some text besides Blazor's hidden error banner (the shell before Blazor renders shows none);
//   - Blazor WebAssembly's loading placeholder, if the template has one, is gone;
//   - the DOM hasn't changed for 750 ms.
// Under a 10 s cap from the latest navigation, and 30 s in all. Every signal matters: with tabs loading at once, an app
// can pause for over a second with no DOM change while it starts up or waits for data, and a quiet DOM alone took that
// for a rendered page.
// After something was typed and sent (a step with fill, click-steps.mjs), the page isn't settled while it shows it's
// busy (aria-busy, a progress bar, a text box disabled while it answers), for up to a minute: a chat's reply can take
// that long with the DOM quiet, and over Blazor Server's socket there's no request to see.
// Redirects are waited out: an app that signs in in the browser (Blazor WebAssembly with Entra ID, say) loads an empty
// shell, goes to the identity provider and back, and only then renders. Each new document is watched afresh, and a page
// isn't settled until it has been quiet since the last navigation.

/** Starts counting a tab's in-flight fetch/XHR requests; pass the result to settlePage after each navigation. */
export function trackRequests(page) {
  const pending = new Map();
  page.on('request', r => { if (r.resourceType() === 'fetch' || r.resourceType() === 'xhr') pending.set(r, Date.now()); });
  const end = r => pending.delete(r);
  page.on('requestfinished', end);
  page.on('requestfailed', end);
  return pending;
}

/** Resolves once the page has settled (see above) or after the cap; returns how long it waited. */
export async function settlePage(page, pending, { cap = 10000, quiet = 750, longRequest = 5000, hardCap = 30000, replyCap = 60000 } = {}) {
  const start = Date.now();
  // Something was just sent: wait for the reply too.
  const replying = page.__tsSentAt && start - page.__tsSentAt < 30000;
  if (replying) { cap = Math.max(cap, replyCap); hardCap = Math.max(hardCap, replyCap); }
  let navigatedAt = start;
  const onNavigated = frame => { if (frame === page.mainFrame()) navigatedAt = Date.now(); };
  page.on('framenavigated', onNavigated);
  // Watches the current document for changes; a no-op on one already watched. Run again after each navigation.
  const watch = () => page.evaluate(() => {
    if (window.__tsWatching) return;
    window.__tsWatching = true;
    window.__tsLastChange = Date.now();
    new MutationObserver(() => { window.__tsLastChange = Date.now(); })
      .observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
  }).catch(() => { });
  try {
    await watch();
    while (Date.now() - navigatedAt < cap && Date.now() - start < hardCap) {
      await new Promise(r => setTimeout(r, 100));
      const busy = [...pending.values()].some(t => Date.now() - t < longRequest);
      if (busy) continue;
      const state = await page.evaluate(replying => {
        const banner = document.getElementById('blazor-error-ui');
        const text = (document.body?.innerText ?? '').replace(banner?.innerText ?? '', '').trim();
        return {
          watching: !!window.__tsWatching,
          quietFor: Date.now() - (window.__tsLastChange ?? 0),
          hasContent: text.length > 0,
          loading: !!document.querySelector('.loading-progress, .loading-progress-text')
            || (replying && Array.from(document.querySelectorAll('[aria-busy=true], [role=progressbar], progress, textarea:disabled')).some(e => e.checkVisibility()))
        };
      }, !!replying).catch(() => null);
      // The document was replaced mid-check (a redirect): wait for the new one, then watch it.
      if (!state) { await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => { }); await watch(); continue; }
      if (!state.watching) { await watch(); continue; }
      if (state.hasContent && !state.loading && state.quietFor >= quiet && Date.now() - navigatedAt >= quiet) break;
    }
  } finally {
    page.off('framenavigated', onNavigated);
  }
  return Date.now() - start;
}
