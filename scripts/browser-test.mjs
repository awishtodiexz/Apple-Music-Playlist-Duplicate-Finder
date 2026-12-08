import { fixture } from './fixtures/player.mjs';
import { auditAccessibility } from './a11y-audit.mjs';
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

// Position lists glue each separator to the position before it with a no-break space.
const plain = text => text.replace(/\u00a0/g, ' ');
const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));

let browser;
try {
  browser = await chromium.launch({
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport: { width: 380, height: 640 } });
  // Generous default: CI can run browser suites alongside other jobs. Assertions
  // still require the exact state; only the wait for that state is relaxed.
  context.setDefaultTimeout(45_000);
  // Every http(s) origin contacted by the fixture page or popup is recorded. The
  // popup has no backend, so only the two controlled fixture origins are allowed.
  const requestOrigins = new Set();
  context.on('request', request => {
    const url = request.url();
    if (/^https?:/i.test(url)) requestOrigins.add(new URL(url).origin);
  });
  async function openOptions() {
    if (await popup.locator('#results-tools-toggle').isHidden()) {
      await popup.keyboard.press('/');
      await popup.waitForFunction(() => !document.querySelector('#results-tools-toggle').hidden);
    }
    if (await popup.locator('#results-options').isHidden()) await popup.locator('#results-tools-toggle').click();
  }
  async function openSettings() {
    if (!(await popup.locator('#settings').evaluate(el => el.open))) await popup.locator('#settings > summary').click();
  }
  async function fillSearch(page, value) {
    if (await page.locator('#search-shell').isHidden()) {
      await page.keyboard.press('/');
      await page.waitForFunction(() => !document.querySelector('#search-shell').hidden);
    }
    await page.locator('#results-search').fill(value);
  }
  async function openSongRows() {
    for (const row of await popup.locator('.song-details').all()) {
      if (!(await row.evaluate(el => el.open))) await row.locator('summary').click();
    }
  }
  async function assertAccessible(page, state) {
    const audit = await page.evaluate(auditAccessibility);
    assert.deepEqual(audit.findings, [], `${state} accessibility findings:\n${audit.findings.join('\n')}`);
    assert.ok(audit.checkedControls > 0, `${state} must expose at least one control`);
    return audit;
  }
  async function captureEvidence(page, name, options = {}) {
    if (!process.env.AMDF_EVIDENCE_DIR) return;
    await mkdir(process.env.AMDF_EVIDENCE_DIR, { recursive: true });
    await page.screenshot({ path: `${process.env.AMDF_EVIDENCE_DIR}/${name}`, ...options });
  }
  // All Apple traffic is local fixture content. Nothing authenticates or reaches Apple.
  await context.route('https://music.apple.com/**', route => route.fulfill({ contentType: 'text/html', body: fixture }));
  const assets = new Map(await Promise.all(['popup.html', 'popup.css', 'popup.js'].map(async name =>
    [name, await readFile('dist/' + name, 'utf8')])));
  assets.set('icon-32.png', await readFile('dist/icon-32.png'));
  await context.route('https://playlist-duplicate-finder.test/**', route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const contentTypes = { 'popup.html': 'text/html', 'popup.css': 'text/css', 'popup.js': 'text/javascript', 'icon-32.png': 'image/png' };
    return route.fulfill({ status: assets.has(name) ? 200 : 404, body: assets.get(name) || '',
      contentType: contentTypes[name] || 'text/plain',
      headers: { 'Content-Security-Policy': manifest.content_security_policy.extension_pages } });
  });
  const apple = await context.newPage();
  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const popup = await context.newPage();
  // Explicit Chrome-API adapter: this tests the bundled UI and serialized function in
  // the player's MAIN world. It does NOT test installing the extension or activeTab.
  const bindPlayer = async page => {
    await page.exposeBinding('readPlayerUrl', () => apple.url());
    await page.exposeBinding('executeInPlayer', async (_source, payload) => apple.evaluate(
      ({ functionSource, request }) => (0, eval)('(' + functionSource + ')')(request), payload,
    ));
  };
  await bindPlayer(popup);
  const installChromeMock = version => {
    if (location.search.includes('reset')) {
      localStorage.clear();
      // Existing scenarios exercise the explicit inline-scan choice.
      localStorage.setItem('amdf:scan-window:v1', 'false');
    }
    window.chrome = {
      runtime: {
        getManifest: () => ({ version }),
        getURL: path => 'https://playlist-duplicate-finder.test/' + path,
        getContexts: async filter => {
          const windows = JSON.parse(localStorage.getItem('amdf:test:windows') || '{}');
          // Real Chromium reports an extension page in a popup-type window as a TAB
          // context; POPUP is only the action popup. The mock must match that truth.
          return Object.entries(windows).filter(([, url]) => url).map(([id, url]) => ({
            contextId: `context-${id}`, contextType: 'TAB', documentUrl: url, frameId: 0,
            incognito: false, tabId: -1, windowId: Number(id),
          })).filter(context =>
            (!filter?.contextTypes || filter.contextTypes.includes(context.contextType)) &&
            (!filter?.windowIds || filter.windowIds.includes(context.windowId)));
        },
      },
      action: {
        setBadgeText: async ({ text, tabId }) => { window.__badge = text; window.__badgeTabId = tabId; },
        setBadgeBackgroundColor: async ({ tabId }) => { window.__badgeColorTabId = tabId; },
      },
      windows: {
        create: async options => {
          const count = (Number(localStorage.getItem('amdf:test:createCount')) || 0) + 1;
          localStorage.setItem('amdf:test:createCount', String(count));
          window.__createCount = count;
          window.__createdWindow = options;
          const id = 100 + count;
          window.__createdWindowId = id;
          const windows = JSON.parse(localStorage.getItem('amdf:test:windows') || '{}');
          windows[id] = options.url;
          localStorage.setItem('amdf:test:windows', JSON.stringify(windows));
          return { id };
        },
        getAll: async () => Object.keys(JSON.parse(localStorage.getItem('amdf:test:windows') || '{}'))
          .map(id => ({ id: Number(id) })),
        update: async (id, info) => {
          window.__updatedWindow = { id, info };
          localStorage.setItem('amdf:test:updatedWindow', JSON.stringify({ id, info }));
        },
      },
      extension: {
        getViews: ({ windowId }) => {
          window.__getViewsUsed = (window.__getViewsUsed || 0) + 1;
          const url = JSON.parse(localStorage.getItem('amdf:test:windows') || '{}')[windowId];
          return url ? [{ location: { href: url } }] : [];
        },
      },
      tabs: {
        query: async () => [{
          id: Number(localStorage.getItem('amdf:test:activeTab')) || 1,
          url: await window.readPlayerUrl(),
          windowId: 1,
        }],
        get: async id => ({ id, url: await window.readPlayerUrl(), windowId: 1 }),
        update: async (id, info) => {
          window.__updatedTab = { id, info };
          localStorage.setItem('amdf:test:updatedTab', JSON.stringify({ id, info }));
        },
        onUpdated: { addListener: listener => (window.__tabUpdated ??= []).push(listener) },
        onRemoved: { addListener: listener => (window.__tabRemoved ??= []).push(listener) },
      },
      scripting: { executeScript: async ({ target, world, func, args }) => {
        if (world !== 'MAIN' || ![1, 2].includes(target.tabId) || target.frameIds[0] !== 0) throw new Error('Unexpected injection');
        return [{ frameId: 0, result: await window.executeInPlayer({ functionSource: func.toString(), request: args[0] }) }];
      } },
    };
  };
  await popup.addInitScript(installChromeMock, manifest.version);
  // A second live popup page stands in for an already-open scan window.
  async function spawnPopupPage() {
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    await bindPlayer(page);
    await page.addInitScript(installChromeMock, manifest.version);
    return page;
  }
  const pageErrors = [];
  popup.on('pageerror', error => pageErrors.push(error.message));
  const popupUrl = 'https://playlist-duplicate-finder.test/popup.html';
  // The toolbar popup is always 380px wide. Only the pop-out window can be narrower, and
  // popup.ts marks it with data-window. Narrow viewports here stand in for that window.
  const resizePopup = async (page, viewport) => {
    await page.setViewportSize(viewport);
    await page.evaluate(narrow => {
      if (narrow) document.documentElement.dataset.window = 'pop-out';
      else if (!new URLSearchParams(location.search).has('tab')) delete document.documentElement.dataset.window;
    }, viewport.width < 380);
  };
  // Records what a screen reader is told (the announcer) and every status detail with the bar beside it.
  const recordStatus = page => page.evaluate(() => {
    window.__announced = [];
    window.__details = [];
    const bar = document.querySelector('#scan-progress');
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) window.__announced.push(node.textContent);
    }).observe(document.querySelector('#status-announcer'), { childList: true, characterData: true, subtree: true });
    new MutationObserver(() => window.__details.push({
      text: document.querySelector('#status-detail').textContent,
      value: bar.hasAttribute('value') ? bar.value : null, max: bar.max,
    })).observe(document.querySelector('#status-detail'), { childList: true, characterData: true, subtree: true });
    window.__metrics = [];
    new MutationObserver(() => window.__metrics.push({
      text: document.querySelector('#scan-count').textContent,
      value: bar.hasAttribute('value') ? bar.value : null, max: bar.max,
    })).observe(document.querySelector('#scan-count'), { childList: true, characterData: true, subtree: true });
  });
  let scenarioCount = 0;
  for (const apiMode of ['legacy', 'v3']) {
    async function open(scenario, path = '/us/library/playlist/p.fixture') {
      scenarioCount++;
      await apple.evaluate(({ scenario, path, apiMode }) => {
        window.scenario = scenario;
        window.apiMode = apiMode;
        window.requests = [];
        window.fixtureDelay = 25;
        window.revision = 'rev-1';
        history.replaceState({}, '', path);
      }, { scenario, path, apiMode });
      await popup.goto(popupUrl + '?reset=1');
    }
    async function scan() {
      await popup.locator('#scan').click();
      await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    }
    for (const scenario of ['duplicates', 'mixed']) {
      await open(scenario);
      await popup.getByRole('button', { name: 'Scan for duplicates', exact: true }).waitFor({ state: 'visible' });
      await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
      assert.equal(await popup.locator('#version').textContent(), manifest.version);
      if (scenario === 'duplicates') await assertAccessible(popup, `${apiMode} ready state`);
      assert.doesNotMatch(await popup.locator('#status').innerText(), /Error code/);
      assert.equal(await popup.locator('#playlist-name').textContent(), '<img src=x onerror=alert(1)> My playlist');
      assert.equal(await popup.locator('main img').count(), 0);
      await recordStatus(popup);
      assert.equal(await popup.locator('#status-detail').textContent(), 'Finds exact copies of the same song and where each copy appears. Scanning never changes your library. Keep this popup open while scanning.');
      await popup.locator('#scan').click();
      await popup.getByRole('heading', { name: 'Scanning playlist…', exact: true }).waitFor();
      await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
      assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
      // The start is announced even though "Ready to scan this playlist" was announced moments before; each
      // phase is announced once, and the per-page progress in between is not.
      const announced = await popup.evaluate(() => window.__announced);
      assert.deepEqual(announced.map(text => /^(Scanning playlist|Checking playlist|Scan complete)/.exec(text)?.[1]),
        ['Scanning playlist', 'Checking playlist', 'Scan complete']);
      assert.match(announced[0], /Connecting to Apple Music…/);
      assert.match(await popup.locator('#status-detail').textContent(), /245 songs checked · 1 repeated song · 2 extra copies/);
      // The scan timestamp is visible in the summary without opening Scan details.
      assert.equal(await popup.locator('#scan-details').evaluate(el => el.open), false);
      assert.equal(await popup.locator('#snapshot-note').isVisible(), true);
      assert.match(await popup.locator('#snapshot-note').textContent(), /^Scanned /);
      // Progress is visual; only phase changes reach the dedicated announcer.
      assert.equal(await popup.locator('#status').getAttribute('aria-live'), null);
      await popup.waitForFunction(() => /Scan complete/.test(document.querySelector('#status-announcer').textContent));
      assert.equal(await popup.locator('#duplicate-list li').count(), 1);
      assert.equal(await popup.locator('.song-details').evaluate(el => el.open), false);
      assert.equal(await popup.locator('.positions').count(), 0);
      await openSongRows();
      assert.equal(await popup.locator('.song-details').evaluate(el => el.open), true);
      assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');
      assert.equal(await popup.locator('.song').textContent(), 'Numb');
      assert.equal(await popup.locator('.artist').textContent(), 'Linkin Park');
      assert.equal(await popup.locator('.positions-title').textContent(), 'First and later playlist positions');
      assert.equal(plain(await popup.locator('.keep').textContent()), 'Reference copy #1');
      assert.equal(plain(await popup.locator('.extras').textContent()), 'Later copies #101 · #245');
      assert.equal(await popup.evaluate(() => document.querySelector('#scan-details').contains(document.querySelector('#status'))), false);
      assert.match(await popup.locator('#session-log').textContent(), /Scan completed/);
      await openOptions();
      assert.match(await popup.locator('.filter-note').textContent(), /Exact copies share an Apple Music ID/);
      await popup.locator('#results-tools-toggle').click();
      assert.equal(await popup.locator('#summary-title').textContent(), '1 repeated song');
      assert.deepEqual(await popup.locator('#summary-detail .summary-metric').allTextContents(), ['2 extra copies', '245 songs scanned']);
      // The window title carries the scan outcome so a background scan window is
      // readable in the taskbar and window switcher.
      assert.equal(await popup.evaluate(() => document.title), '1 repeated song · <img src=x onerror=alert(1)> My playlist — Duplicate Finder');
      assert.equal(await popup.locator('.copy-count').textContent(), '3 copies');
      assert.equal(await popup.locator('.row-positions').textContent(), '#1 · #101 …');
      // Read-only: nothing on screen offers to remove, check off or verify songs.
      assert.equal(await popup.locator('#checklist-toggle, #removal-checklist, #verify-changes, #back-results, .remove-count').count(), 0);
      assert.match(await popup.locator('main').textContent(), /Copy cleanup list/);
      assert.doesNotMatch(await popup.locator('main').textContent(), /remove duplicates automatically|delete duplicates/i);
      assert.equal(await popup.locator('.lookalike').count(), 0);
      // The document scrolls; the list area is neither a tab stop nor a region.
      assert.equal(await popup.locator('#results-scroll').getAttribute('tabindex'), null);
      assert.equal(await popup.locator('#results-scroll').getAttribute('role'), null);
      assert.deepEqual(await popup.evaluate(() => ['body > header', 'body > main']
        .map(selector => document.querySelectorAll(selector).length)), [1, 1], 'header and main are sibling landmarks');
      assert.equal(await popup.getByRole('banner').count(), 1);
      assert.equal(await popup.getByRole('contentinfo').count(), 0);
      assert.equal(await popup.locator('#results-scope').isHidden(), true);
      assert.equal(await popup.locator('#summary-heading > #scan').count(), 1);
      assert.equal(await popup.locator('#scan').textContent(), 'Scan again');
      // Scan again is deliberately demoted after a completed scan so the review list leads.
      const scanStyle = () => popup.evaluate(() => {
        const scan = document.querySelector('#scan');
        const computed = getComputedStyle(scan);
        return {
          background: computed.backgroundColor,
          color: computed.color,
          disabled: scan.disabled,
          secondary: scan.classList.contains('secondary'),
          theme: document.documentElement.dataset.theme || 'auto',
        };
      });
      const assertScanSecondary = style => {
        assert.equal(style.background, style.theme === 'dark' ? 'rgb(27, 35, 44)' : 'rgb(255, 255, 255)');
        assert.equal(style.color, style.theme === 'dark' ? 'rgb(240, 237, 228)' : 'rgb(17, 20, 24)');
        assert.equal(style.disabled, false);
        assert.equal(style.secondary, true);
      };
      await assertScanSecondary(await scanStyle());
      await popup.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await popup.waitForFunction(() => getComputedStyle(document.querySelector('#scan')).backgroundColor === 'rgb(27, 35, 44)');
      await assertScanSecondary(await scanStyle());
      await popup.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      assert.equal(await popup.evaluate(() => window.__badge), '1');
      const paths = await apple.evaluate(() => window.requests);
      assert.equal(paths.length, 6);
      assert.ok(paths.every(path => /^\/v1\/me\/library\/playlists\/p\.fixture(?:\/tracks\?|$)/.test(path)));
      await captureEvidence(popup, 'popup-results.png', { fullPage: true });
      const audit = await assertAccessible(popup, `${apiMode} results state`);
      assert.ok(audit.checkedContrast >= 10, 'results state should exercise text contrast checks');
    }
    console.log(`PASS (${apiMode}): bundled UI and serialized MAIN function through Chrome-API adapter, 245-track pagination, mixed identifiers, progress, results, safe text rendering`);

    // Catalog playlists use the catalog endpoint. A same-ID route change to a
    // different storefront is a different visible playlist and must be rejected.
    await open('publicCatalog', '/us/playlist/fixture/pl.fixture');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    await openSongRows();
    assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');
    const catalogPaths = await apple.evaluate(() => window.requests);
    assert.equal(catalogPaths.length, 6);
    assert.ok(catalogPaths.every(path => /^\/v1\/catalog\/us\/playlists\/pl\.fixture(?:\/tracks\?|$)/.test(path)));
    await open('navigateStorefront', '/us/playlist/fixture/pl.fixture');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
    assert.match(await popup.locator('#status-detail').textContent(), /playlist or tab changed/);
    assert.equal(await popup.locator('#status').getAttribute('data-code'), 'PAGE_CHANGED');
    assert.equal(await popup.locator('#results').isVisible(), false);
    console.log(`PASS (${apiMode}): signed-out public catalog scan and same-ID regional route change rejection`);

    await open('duplicates', '/playlist/fixture/pl.fixture');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    assert.equal(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:last-scan:v1')).storefront), 'us');
    await popup.goto('about:blank');
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => /Scan again to refresh/.test(document.querySelector('#status-detail').textContent));
    assert.equal(await popup.locator('#status-title').textContent(), 'Showing last scan');
    await openSongRows();
    assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');
    await captureEvidence(popup, `regionless-restored-${apiMode}.png`, { fullPage: true });
    await apple.evaluate(() => { window.storefrontId = 'gb'; });
    const usSnapshot = await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1'));
    await apple.evaluate(() => { window.scenario = 'internal'; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
    assert.equal(await popup.locator('#results').isVisible(), false);
    assert.equal(await popup.evaluate(() => window.__badge), '');
    assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), usSnapshot);
    console.log(`PASS (${apiMode}): failed gb rescan hides us results and badge without deleting us cache`);
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await apple.evaluate(() => { window.requests = []; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    const switchedPaths = await apple.evaluate(() => window.requests);
    assert.ok(switchedPaths.length >= 3);
    assert.ok(switchedPaths.every(path => path.startsWith('/v1/catalog/gb/playlists/pl.fixture')));
    assert.equal(await popup.locator('#scan-comparison').isVisible(), false);
    assert.equal(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:last-scan:v1')).storefront), 'gb');
    await captureEvidence(popup, `region-switch-rescan-${apiMode}.png`, { fullPage: true });
    console.log(`PASS (${apiMode}): regionless Scan again re-resolves gb, omits us comparison and caches gb`);
    await apple.evaluate(() => { window.storefrontId = 'us'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
    assert.equal(await popup.locator('#results').isVisible(), false);
    await apple.evaluate(() => { window.storefrontId = 'gb'; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    assert.equal(await popup.locator('#scan-comparison').isVisible(), true);
    assert.match(await popup.locator('#scan-comparison').textContent(), /Compared with scan from/);
    // The same fallback baseline must retain the unidentified-song comparison guard.
    await popup.evaluate(() => {
      const cached = JSON.parse(localStorage.getItem('amdf:last-scan:v1'));
      cached.unidentified = 1;
      localStorage.setItem('amdf:last-scan:v1', JSON.stringify(cached));
    });
    await apple.evaluate(() => { window.storefrontId = 'us'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
    await apple.evaluate(() => { window.storefrontId = 'gb'; });
    await scan();
    assert.match(await popup.locator('#scan-comparison').textContent(), /changes cannot be confirmed/);
    console.log(`PASS (${apiMode}): newly resolved storefront finds stored comparison and honors unidentified songs`);
    await apple.evaluate(() => { window.scenario = 'unavailable'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Could not connect');
    assert.equal(await popup.locator('#results').isVisible(), false);
    await apple.evaluate(() => { delete window.storefrontId; });
    console.log(`PASS (${apiMode}): regionless catalog cache restores on reopen; different or unavailable storefront never restores`);

    await open('duplicates', '/gb/playlist/fixture/pl.fixture');
    await scan();
    const cacheBeforeMidscanSwitch = await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1'));
    await apple.evaluate(() => {
      window.scenario = 'switchPlayerStorefront';
      window.requests = [];
      window.storefrontId = 'us';
      history.replaceState({}, '', '/playlist/fixture/pl.fixture');
    });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
    assert.equal(await popup.locator('#status').getAttribute('data-code'), 'PAGE_CHANGED');
    assert.equal(await popup.locator('#results').isVisible(), false);
    assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), cacheBeforeMidscanSwitch);
    assert.ok((await apple.evaluate(() => window.requests)).some(path => path.includes('offset=100')));
    await captureEvidence(popup, `midscan-region-switch-${apiMode}.png`, { fullPage: true });
    await apple.evaluate(() => { delete window.storefrontId; });
    console.log(`PASS (${apiMode}): mid-scan regionless storefront switch fails PAGE_CHANGED without partial results or cache overwrite`);

    await open('missingPlayerStorefront', '/playlist/fixture/pl.fixture');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    assert.equal(await popup.locator('#results').isVisible(), true);
    assert.equal(await apple.evaluate(() => Object.hasOwn(window, 'storefrontId') && window.storefrontId === undefined), true);
    const transientPaths = await apple.evaluate(() => window.requests);
    assert.ok(transientPaths.some(path => path.includes('offset=200')));
    assert.ok(transientPaths.every(path => path.startsWith('/v1/catalog/us/playlists/pl.fixture')));
    assert.equal(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:last-scan:v1')).storefront), 'us');
    await apple.evaluate(() => { delete window.storefrontId; });
    console.log(`PASS (${apiMode}): undefined storefront mid-scan keeps reading and caching the pinned us region`);
    await openSettings();
    await popup.getByRole('button', { name: 'Clear saved results' }).click();
    await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
    assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), null,
      'a regionless scan is cleared using its resolved storefront');

    await open('duplicates');
    await scan();
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    // Minimum-copies filter hides smaller groups, including the count wording in the title.
    assert.equal(await popup.getByLabel('Search duplicate songs').isVisible(), false, 'search starts hidden for a small result set');
    assert.equal(await popup.getByLabel('Sort duplicate songs').isVisible(), false, 'sort starts hidden for a small result set');
    await popup.getByRole('button', { name: 'Search', exact: true }).click();
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-search');
    await openOptions();
    await popup.locator('#results-min').selectOption('4');
    assert.equal(await popup.locator('#results-scope').textContent(), '0 of 1 matching');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.locator('#results-empty').isVisible(), true);
    await openOptions();
    await popup.locator('#results-min').selectOption('2');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    // Copy is stubbed here so the assertion does not depend on headless clipboard policy.
    await popup.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedResults = text; } },
      });
    });
    assert.equal(await popup.getByLabel('Search duplicate songs').isVisible(), true, 'search stays available once revealed');
    assert.equal(await popup.getByLabel('Sort duplicate songs').isVisible(), true);
    assert.equal(await popup.locator('#copy-cleanup').textContent(), 'Copy cleanup list');
    assert.equal(await popup.locator('#download-cleanup').textContent(), 'Download CSV');
    await popup.locator('#copy-cleanup').click();
    await popup.waitForFunction(() => Boolean(window.__copiedResults));
    const copied = await popup.evaluate(() => window.__copiedResults);
    assert.match(copied, /Cleanup list —/);
    assert.match(copied, /Numb — Linkin Park\nReference: #1\nLater copies to review: #101 #245/);
    assert.equal(await popup.locator('#results-feedback').textContent(), 'Copied cleanup list for 1 song.');

    // Per-group copy carries only that song's positions and evidence.
    await popup.evaluate(() => { window.__copiedResults = null; });
    await openSongRows();
    await popup.getByRole('button', { name: 'Copy details for Numb by Linkin Park' }).click();
    await popup.waitForFunction(() => Boolean(window.__copiedResults));
    const copiedGroup = await popup.evaluate(() => window.__copiedResults);
    assert.equal(copiedGroup, 'Numb — Linkin Park\n3 copies · positions 1, 101, 245\nApple Music ID: 123');
    // The confirmation is on the row's own button, announced, and never written above the list.
    const rowCopy = popup.locator('.copy-group');
    assert.equal(await rowCopy.textContent(), 'Copied');
    assert.equal(await rowCopy.getAttribute('aria-label'), 'Copied Numb by Linkin Park');
    assert.equal(await popup.locator('#results-announcer').textContent(), 'Copied Numb by Linkin Park.');
    assert.equal(await popup.locator('#results-feedback').textContent(), 'Copied cleanup list for 1 song.', 'a row copy leaves the list feedback alone');
    await popup.waitForFunction(() => document.querySelector('.copy-group').textContent === 'Copy details', null, { timeout: 5_000 });
    assert.equal(await rowCopy.getAttribute('aria-label'), 'Copy details for Numb by Linkin Park');
    assert.equal(await rowCopy.textContent(), 'Copy details');

    const downloadPromise = popup.waitForEvent('download');
    await popup.locator('#download-cleanup').click();
    const download = await downloadPromise;
    assert.match(download.suggestedFilename(), /^apple-music-duplicates-.*\.csv$/);
    const downloadPath = await download.path();
    assert.ok(downloadPath);
    const csv = await readFile(downloadPath, 'utf8');
    assert.match(csv, /Song,Artist,Copies,Extra copies,Positions,Apple Music ID,Album,Duration\r\nNumb,Linkin Park,3,2,1 101 245,123,,/);
    assert.equal(csv.charCodeAt(0), 0xFEFF); // Excel-friendly UTF-8 BOM
    assert.equal(await popup.locator('#results-feedback').textContent(), 'Downloaded CSV for 1 song.');

    // Changing the filters retires feedback about a list that is gone.
    await openOptions();
    await popup.locator('#results-sort').selectOption('copies');
    assert.equal(await popup.locator('#results-feedback').textContent(), '');
    await popup.locator('#copy-cleanup').click();
    await popup.waitForFunction(() => document.querySelector('#results-feedback').textContent !== '');
    await openOptions();
    await popup.locator('#results-min').selectOption('4');
    assert.equal(await popup.locator('#results-feedback').textContent(), '');
    await openOptions();
    await popup.locator('#results-min').selectOption('2');
    await openOptions();
    await popup.locator('#results-sort').selectOption('playlist');
    await popup.locator('#results-kind').selectOption('potential');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.locator('#results-scope').textContent(), '0 of 1 matching');
    await popup.locator('#results-kind').selectOption('exact');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.locator('#results-scope').textContent(), '1 of 1 matching');
    await popup.locator('#results-kind').selectOption('all');
    await popup.locator('#results-tools-toggle').click();

    // "/" focuses search, Escape clears it, and the empty state can reset filters.
    await popup.keyboard.press('/');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-search');
    // Ctrl/Cmd+F also focuses search: the browser find bar cannot search a virtualized list.
    await popup.locator('#results-title').focus();
    await popup.keyboard.press('Control+f');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-search');
    const focusRing = await popup.evaluate(() => {
      const active = document.activeElement;
      const style = getComputedStyle(active);
      return { visible: active.matches(':focus-visible'), width: style.outlineWidth, style: style.outlineStyle };
    });
    assert.equal(focusRing.visible, true);
    assert.equal(focusRing.style, 'solid');
    assert.ok(parseFloat(focusRing.width) >= 2);
    await popup.keyboard.type('numb');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    await popup.keyboard.press('Escape');
    assert.equal(await popup.locator('#results-search').inputValue(), '');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-search');
    await popup.keyboard.press('Escape');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-title', 'a second Escape must not drop focus onto the body');
    await fillSearch(popup, 'zzz');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    await popup.waitForFunction(() => /0 of 1 songs match/.test(document.querySelector('#results-announcer').textContent));
    assert.equal(await popup.locator('#results-title').getAttribute('aria-live'), null);
    await popup.getByRole('button', { name: 'Clear search and filters' }).click();
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.locator('#results-search').inputValue(), '');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'results-search');

    // A completed scan survives closing and reopening the popup.
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan' && document.querySelector('#status').hidden);
    assert.equal(await popup.locator('#scan-details').evaluate(el => el.open), false);
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    await popup.waitForFunction(() => /Scan again to refresh/.test(document.querySelector('#status-detail').textContent));
    assert.match(await popup.locator('#status-detail').textContent(), /Scanned .*Scan again to refresh/);
    assert.equal(await popup.locator('#status').isHidden(), true, 'a current cached scan does not duplicate its own summary');

    // A changed modification marker marks the cached scan as stale.
    await apple.evaluate(() => { window.scenario = 'edited'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => /changed since this scan/.test(document.querySelector('#status-detail').textContent));
    assert.equal(await popup.locator('#status').isVisible(), true, 'a stale cached scan keeps its warning visible');
    assert.match(await popup.locator('#status-detail').textContent(), /Scanned .*The playlist changed since this scan\. Scan again to refresh\./);

    // Without a marker on either side, freshness is unknown and says so instead of claiming it is current.
    await apple.evaluate(() => { window.scenario = 'noMarker'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => /Could not check whether the playlist changed since then\./.test(document.querySelector('#status-detail').textContent));
    assert.doesNotMatch(await popup.locator('#status-detail').textContent(), /Scan again to refresh/);
    assert.equal(await popup.locator('#scan').textContent(), 'Scan again');

    // Cached results stay visible when MusicKit is unavailable.
    await apple.evaluate(() => { window.scenario = 'unavailable'; });
    await popup.goto(popupUrl);
    await popup.getByRole('heading', { name: 'Showing last scan' }).waitFor();
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    await popup.waitForFunction(() => document.querySelector('#status').dataset.code === 'MUSICKIT_UNAVAILABLE');
    // The cached summary keeps its place; the failure sits in its own error element and names the button.
    assert.equal(await popup.locator('#status-title').textContent(), 'Showing last scan');
    assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
    assert.match(await popup.locator('#status-detail').textContent(), /Scanned /);
    assert.doesNotMatch(await popup.locator('#status-detail').textContent(), /finished loading/);
    assert.equal(await popup.locator('#status-problem').isVisible(), true);
    assert.equal(await popup.locator('#status-problem').getAttribute('data-error'), 'true');
    assert.match(await popup.locator('#status-problem').textContent(), /hasn't finished loading.*Retry connection/);
    assert.equal(await popup.locator('#status').getAttribute('data-code'), 'MUSICKIT_UNAVAILABLE');
    assert.equal(await popup.locator('#scan').textContent(), 'Retry connection');
    await assertAccessible(popup, `${apiMode} last scan with a connection error`);
    // Reconnecting after the player recovers keeps the cache and enables a rescan.
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await popup.locator('#scan').click();
    await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again');
    assert.match(await popup.locator('#status-detail').textContent(), /Scan again to refresh/);
    assert.equal(await popup.locator('#status-problem').isVisible(), false);

    // Opening the popup on a different playlist clears the previous badge.
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    await apple.evaluate(() => history.replaceState({}, '', '/us/library/playlist/p.other'));
    await popup.goto(popupUrl);
    await popup.getByRole('heading', { name: 'Ready to scan this playlist' }).waitFor();
    assert.equal(await popup.evaluate(() => window.__badge), '');
    await apple.evaluate(() => history.replaceState({}, '', '/us/library/playlist/p.fixture'));
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
    // The cached paint is immediate; wait for the reconnect to finish before clearing.
    await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again');

    await openOptions();
    await popup.locator('#results-sort').selectOption('copies');
    await openSettings();
    await popup.getByRole('button', { name: 'Clear saved results' }).click();
    await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
    assert.equal(await popup.locator('#snapshot-note').textContent(), '');
    assert.equal(await popup.locator('.filter-note').isVisible(), false);
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'scan');
    assert.equal(await popup.locator('#results-sort').inputValue(), 'playlist');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.evaluate(() => window.__badge), '');
    assert.equal(await popup.locator('#scan').textContent(), 'Scan for duplicates');
    // Clear is serialized through the same Web Lock reads and saves use.
    await popup.evaluate(() => navigator.locks.request('amdf:scan-cache', () => {}));
    assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), null);
    console.log(`PASS (${apiMode}): copy (all and per song), CSV with BOM, minimum-copies filter, keyboard search, filter reset, toolbar badge, scan-again label, stale-cache notice, cached last scan, and explicit clear`);

    // A failed rescan must not replace the last successful result: keep the
    // completed result, badge and Clear action, and label them as previous results.
    await open('duplicates');
    await scan();
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    await recordStatus(popup);
    await apple.evaluate(() => { window.scenario = 'network'; });
    await scan();
    // A slow request says so before it waits, with the songs already retrieved, and the bar agrees with the text.
    const details = await popup.evaluate(() => window.__details);
    for (const attempt of [1, 2]) {
      assert.ok(details.some(({ text }) => text.startsWith(`Apple Music is slow to respond. Retrying (${attempt} of 2)…`)),
        `retry ${attempt} was shown with its progress`);
    }
    const countLine = /^([\d,]+) \/ ([\d,]+) songs$/;
    for (const { text, value, max } of await popup.evaluate(() => window.__metrics)) {
      const counted = countLine.exec(text);
      if (counted) assert.deepEqual([value, max], [Number(counted[1].replace(/,/g, '')), Number(counted[2].replace(/,/g, ''))], text);
    }
    assert.ok((await popup.evaluate(() => window.__announced)).some(text => text.includes('Retrying (1 of 2)')), 'a retry is announced');
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
    assert.match(await popup.locator('#status-detail').textContent(), /could not be reached/);
    assert.match(await popup.locator('#status-detail').textContent(), /Showing your last scan from/);
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    await openSongRows();
    assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    await openSettings();
    assert.equal(await popup.locator('#clear-results').isVisible(), true);
    assert.equal(await popup.locator('#scan').textContent(), 'Retry scan');
    await popup.locator('#settings > summary').press('Escape');
    assert.equal(await popup.locator('#settings').evaluate(el => el.open), false);
    assert.equal(await popup.locator('#settings > summary').evaluate(el => document.activeElement === el), true);
    const retainedCache = await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:last-scan:v1')));
    assert.equal(retainedCache.groups.length, 1);
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');

    // Cancelling a rescan keeps the same last successful result and badge.
    await apple.evaluate(() => { window.requests = []; window.fixtureDelay = 600; });
    await popup.locator('#scan').click();
    await popup.waitForFunction(() => !document.querySelector('#cancel').hidden);
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    // While scanning, progress leads and Cancel is a compact secondary action.
    const scanning = await popup.evaluate(() => {
      const scan = document.querySelector('#scan');
      const actions = getComputedStyle(document.querySelector('.actions'));
      const cancel = getComputedStyle(document.querySelector('#cancel'));
      return { disabled: scan.disabled, actions: actions.display, cancelWidth: parseFloat(cancel.width), progressWidth: document.querySelector('#scan-progress').offsetWidth };
    });
    assert.equal(scanning.disabled, true);
    assert.equal(scanning.actions, 'none');
    assert.ok(scanning.cancelWidth < scanning.progressWidth / 2);
    await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')));
    // A scan window's title reports live progress while the scan runs in the background.
    await popup.waitForFunction(() => /^\d+% · .+ — Duplicate Finder$/.test(document.title));
    await popup.getByRole('button', { name: 'Cancel scan', exact: true }).click();
    await popup.getByRole('heading', { name: 'Scan cancelled', exact: true }).waitFor();
    // Cancelling restores the title of the results still on screen.
    await popup.waitForFunction(() => document.title === '1 repeated song · <img src=x onerror=alert(1)> My playlist — Duplicate Finder');
    assert.match(await popup.locator('#status-detail').textContent(), /Showing your last scan from/);
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    assert.equal(await popup.locator('#scan').textContent(), 'Scan again');
    await apple.evaluate(() => { window.fixtureDelay = 25; });

    // Closing the popup mid-scan discards the in-progress scan; the cached
    // completed scan and badge are restored on reopen.
    await apple.evaluate(() => { window.requests = []; window.fixtureDelay = 600; });
    await popup.locator('#scan').click();
    await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')));
    await apple.evaluate(() => { window.fixtureDelay = 25; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again');

    // Copy and CSV keep the cached playlist name when the player is unavailable.
    await apple.evaluate(() => { window.scenario = 'unavailable'; });
    await popup.evaluate(() => {
      const cached = JSON.parse(localStorage.getItem('amdf:last-scan:v1'));
      cached.scannedAt = new Date(2020, 0, 2, 12).getTime();
      localStorage.setItem('amdf:last-scan:v1', JSON.stringify(cached));
    });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status').dataset.code === 'MUSICKIT_UNAVAILABLE');
    await popup.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedResults = text; } },
      });
    });
    await popup.locator('#copy-cleanup').click();
    await popup.waitForFunction(() => Boolean(window.__copiedResults));
    assert.match(await popup.evaluate(() => window.__copiedResults),
      /^Cleanup list — <img src=x onerror=alert\(1\)> My playlist/);
    const cachedDownloadPromise = popup.waitForEvent('download');
    await popup.locator('#download-cleanup').click();
    const cachedDownload = await cachedDownloadPromise;
    assert.match(cachedDownload.suggestedFilename(),
      /^apple-music-duplicates-img-src-x-onerror-alert-1-My-playlist-2020-01-02\.csv$/);

    // Clearing while the player is still connecting must not let the in-flight
    // metadata response resurrect a cached-scan status.
    await apple.evaluate(() => { window.scenario = 'duplicates'; window.fixtureDelay = 2_000; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
    await openSettings();
    await popup.getByRole('button', { name: 'Clear saved results' }).click();
    await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
    assert.equal(await popup.locator('#snapshot-note').textContent(), '');
    assert.equal(await popup.locator('.filter-note').isVisible(), false);
    await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan for duplicates');
    assert.equal(await popup.locator('#status-title').textContent(), 'Ready to scan this playlist');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    await popup.waitForFunction(() => window.__badge === '');
    await popup.evaluate(() => navigator.locks.request('amdf:scan-cache', () => {}));
    assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), null);
    await apple.evaluate(() => { window.fixtureDelay = 25; });

    // A matching revision hash is current; the same modification date with a
    // different revision hash is stale even though the date still matches.
    await open('revision');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => /Scan again to refresh/.test(document.querySelector('#status-detail').textContent));
    assert.doesNotMatch(await popup.locator('#status-detail').textContent(), /changed since this scan/);
    await apple.evaluate(() => { window.revision = 'rev-2'; });
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => /changed since this scan/.test(document.querySelector('#status-detail').textContent));
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);

    // Schema-inconsistent cache data is discarded instead of rendered as current.
    await open('duplicates');
    await popup.evaluate(() => localStorage.setItem('amdf:last-scan:v1', JSON.stringify({
      version: 1, playlistId: 'p.fixture', playlistName: 'Fixture', scannedAt: Date.now(),
      unidentified: 0, totalTracks: 245, countVerified: true, modificationChecked: true, notes: '',
      groups: [{ identity: 'catalog:1', name: 'Numb', artist: 'Linkin Park', positions: [1, 101], copies: 3, extraCopies: 2 }],
    })));
    await popup.goto(popupUrl);
    await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
    await popup.waitForFunction(() => window.__badge === '');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.locator('#clear-results').isVisible(), false);

    // After navigating to another playlist, reconnecting must not keep showing
    // the previous playlist's last completed results.
    await open('duplicates');
    await scan();
    await apple.evaluate(() => { window.scenario = 'navigate'; });
    await scan();
    assert.equal(await popup.locator('#status').getAttribute('data-code'), 'PAGE_CHANGED');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.locator('#scan').textContent(), 'Retry connection');
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await popup.getByRole('button', { name: 'Retry connection' }).click();
    await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.locator('#results').isVisible(), false);
    await popup.waitForFunction(() => window.__badge === '');
    console.log(`PASS (${apiMode}): failed/cancelled/mid-scan-close rescans preserve the last completed result and badge; cached copy/CSV naming; revision-based staleness; corrupt cache rejection; playlist switch recovery`);

    // The badge belongs to the scanned tab, not to every tab in the browser.
    await open('duplicates');
    await scan();
    assert.equal(await popup.evaluate(() => window.__badge), '1');
    assert.equal(await popup.evaluate(() => window.__badgeTabId), 1);
    assert.equal(await popup.evaluate(() => window.__badgeColorTabId), 1);

    await open('duplicates');
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    await apple.evaluate(() => { window.scenario = 'edited'; window.requests = []; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    // Fresh baseline metadata + 3 track pages + validation metadata.
    assert.equal((await apple.evaluate(() => window.requests)).length, 5);
    await apple.evaluate(() => { window.scenario = 'duplicates'; });

    // A rescan keeps the previous results, search and sort visible until it
    // completes, and keyboard focus moves Scan -> Cancel -> Scan.
    await open('duplicates');
    await scan();
    await fillSearch(popup, 'numb');
    await openOptions();
    await popup.locator('#results-sort').selectOption('copies');
    await apple.evaluate(() => { window.requests = []; window.fixtureDelay = 600; });
    await popup.locator('#scan').focus();
    await popup.keyboard.press('Enter');
    await popup.waitForFunction(() => !document.querySelector('#cancel').hidden);
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'cancel');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.locator('#results').getAttribute('aria-busy'), 'true');
    assert.equal(await popup.locator('#clear-results').isDisabled(), true);
    await apple.evaluate(() => { window.fixtureDelay = 25; });
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'scan');
    assert.equal(await popup.locator('#results-search').inputValue(), 'numb');
    assert.equal(await popup.locator('#results-sort').inputValue(), 'copies');
    assert.equal(await popup.locator('#results').getAttribute('aria-busy'), null);
    assert.equal(await popup.locator('#clear-results').isDisabled(), false);
    // Cancelling from the keyboard returns focus to Scan instead of the body.
    await apple.evaluate(() => { window.requests = []; window.fixtureDelay = 600; });
    await popup.locator('#scan').focus();
    await popup.keyboard.press('Enter');
    await popup.waitForFunction(() => document.activeElement?.id === 'cancel');
    await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')));
    await popup.keyboard.press('Enter');
    await popup.getByRole('heading', { name: 'Scan cancelled', exact: true }).waitFor();
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'scan');
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.equal(await popup.locator('#results-search').inputValue(), 'numb');
    await apple.evaluate(() => { window.fixtureDelay = 25; });
    // A row focused during a rescan is rebuilt away, and a focused results control is
    // hidden when no repeats remain; focus stays in the results or moves to the summary
    // instead of dropping to the body. A control that stays on screen keeps focus.
    await fillSearch(popup, '');
    for (const [scenario, target, focused] of [
      ['duplicates', '#duplicate-list summary', 'results-title'],
      ['network', '#duplicate-list summary', ''],
      ['distinct', '#duplicate-list summary', 'summary-title'],
      ['empty', '#duplicate-list summary', 'summary-title'],
      ['duplicates', '#results-search', 'results-search'],
      ['distinct', '#results-search', 'summary-title'],
      ['empty', '#results-search', 'summary-title'],
    ]) {
      if (await popup.locator('#results').isHidden()) {
        await apple.evaluate(() => { window.scenario = 'duplicates'; });
        await scan();
      }
      await apple.evaluate(() => { window.fixtureDelay = 600; });
      await popup.locator('#scan').focus();
      await popup.keyboard.press('Enter');
      await popup.waitForFunction(() => document.activeElement?.id === 'cancel');
      await apple.evaluate(next => { window.scenario = next; window.fixtureDelay = 25; }, scenario);
      await popup.locator(target).first().focus();
      if (scenario === 'network') {
        await popup.locator(target).first().press('Enter');
        assert.equal(await popup.locator('.song-details[open]').count(), 1);
      }
      await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
      assert.equal(await popup.evaluate(() => document.activeElement?.id), focused, `${scenario} rescan focus from ${target}`);
      if (scenario === 'network') {
        assert.equal(await popup.locator('.song-details[open]').count(), 1, 'a failed scan preserves open song details');
        assert.equal(await popup.locator(target).first().evaluate(row => row === document.activeElement), true);
      }
    }
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    console.log(`PASS (${apiMode}): per-tab badge, edit before scan accepted, previous results and filters kept during rescan, Scan/Cancel focus handoff, row and results-control focus kept through a rescan`);

    for (const [scenario, title, detail] of [
      ['empty', 'This playlist is empty', /^There are no songs to check\.\nScanned /],
      ['distinct', 'No repeated songs', /^245 songs checked · no repeats found\nScanned /],
    ]) {
      await open(scenario);
      await scan();
      assert.equal(await popup.locator('#status-title').textContent(), title);
      assert.match(await popup.locator('#status-detail').textContent(), detail);
      assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
      assert.equal(await popup.locator('#results').isVisible(), false);
      assert.equal(await popup.locator('#scan').textContent(), 'Scan again');
      await openSettings();
      assert.equal(await popup.locator('#clear-results').isVisible(), true);
      if (scenario === 'empty') {
        assert.notEqual(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), null);
        await popup.goto(popupUrl);
        await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
        await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again');
        await openSettings();
        await popup.getByRole('button', { name: 'Clear saved results' }).click();
        await popup.getByRole('heading', { name: 'Results cleared' }).waitFor();
        await popup.evaluate(() => navigator.locks.request('amdf:scan-cache', () => {}));
        assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:last-scan:v1')), null);
        assert.equal(await popup.locator('#scan-summary').isVisible(), false);
        assert.equal(await popup.locator('#clear-results').isVisible(), false);
      }
    }
    console.log(`PASS (${apiMode}): empty and no-duplicates popup states; empty scan reopens and clears persisted metadata`);

    await open('distinct');
    await scan();
    assert.equal(await popup.locator('#results').isVisible(), false);
    await openSettings();
    assert.equal(await popup.locator('#clear-results').isVisible(), true);
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
    // The cached paint is immediate; let the reconnect finish before clearing so
    // this assertion checks Clear itself, not an in-flight connection update.
    await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again');
    await openSettings();
    assert.equal(await popup.locator('#clear-results').isVisible(), true);
    await openSettings();
    await popup.getByRole('button', { name: 'Clear saved results' }).click();
    await popup.getByRole('heading', { name: 'Results cleared' }).waitFor();
    assert.equal(await popup.locator('#status-title').textContent(), 'Results cleared');
    assert.equal(await popup.locator('#snapshot-note').textContent(), '');
    assert.equal(await popup.locator('.filter-note').isVisible(), false);

    // Clear removes only the scan it was shown for: a newer cache entry saved by
    // another open window between the paint and the click must survive. And it
    // must not report success before the locked storage operation completes.
    await open('duplicates');
    await scan();
    await popup.evaluate(() => localStorage.setItem('amdf:last-scan:v1', JSON.stringify({
      version: 1, playlistId: 'p.newer', playlistName: 'Newer playlist', scannedAt: Date.now() + 60_000,
      groups: [], unidentified: 0, totalTracks: 245, countVerified: true, modificationChecked: true, notes: '',
    })));
    // Hold the scan-cache lock so Clear's storage operation queues behind it.
    await popup.evaluate(async () => {
      const released = new Promise(resolve => { window.__releaseScanCache = resolve; });
      await new Promise(resolve => {
        void navigator.locks.request('amdf:scan-cache', async () => { resolve(); await released; });
      });
    });
    await openSettings();
    await popup.getByRole('button', { name: 'Clear saved results' }).click();
    await popup.waitForTimeout(100);
    assert.notEqual(await popup.locator('#status-title').textContent(), 'Results cleared',
      'Clear must not publish success while its storage operation is still queued');
    await popup.evaluate(() => window.__releaseScanCache());
    await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
    await popup.evaluate(() => navigator.locks.request('amdf:scan-cache', () => {}));
    assert.equal(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:last-scan:v1'))?.playlistId), 'p.newer',
      'clearing the shown scan must not remove a newer cached scan');

    for (const [scenario, message, code] of [
      ['rate', /limiting requests/, 'RATE_LIMIT'], ['network', /could not be reached/, 'NETWORK'],
      ['internal', /Something went wrong in the extension/, 'INTERNAL'],
      ['malformed', /unexpected response/, 'FORMAT'], ['incomplete', /response changed or did not add up/, 'INCOMPLETE'],
      ['truncated', /response changed or did not add up/, 'INCOMPLETE'],
      ['navigate', /playlist or tab changed/, 'PAGE_CHANGED'],
      ['expired', /Sign in/, 'AUTH'], ['resolvedError', /Sign in/, 'AUTH'],
    ]) {
      await open(scenario);
      await scan();
      assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
      assert.match(await popup.locator('#status-detail').textContent(), message);
      assert.equal(await popup.locator('#status').getAttribute('data-code'), `${code}`);
      const sourceRetained = ['rate', 'network', 'internal', 'malformed', 'incomplete', 'truncated'].includes(scenario);
      const retryLabel = sourceRetained ? 'Retry scan' : 'Retry connection';
      assert.equal(await popup.locator('#scan').textContent(), retryLabel);
      // The message names the button the popup actually offers.
      assert.ok((await popup.locator('#status-detail').textContent()).includes(retryLabel), `${scenario} message names ${retryLabel}`);
      assert.equal(await popup.locator('#results').isVisible(), false);
      assert.equal(await popup.locator('#duplicate-list li').count(), 0);
      if (scenario === 'network') await assertAccessible(popup, `${apiMode} error state`);
    }
    console.log(`PASS (${apiMode}): rate limit, expired session, later network failure, malformed page, truncated continuation, incomplete scan, navigation rejection`);

    for (const [scenario, message, code] of [
      ['auth', /Sign in/, 'AUTH'],
      ['unavailable', /hasn't finished loading/, 'MUSICKIT_UNAVAILABLE'],
    ]) {
      await open(scenario);
      await popup.getByRole('heading', { name: 'Could not connect' }).waitFor();
      assert.match(await popup.locator('#status-detail').textContent(), message);
      assert.equal(await popup.locator('#status').getAttribute('data-error'), 'true');
      assert.equal(await popup.locator('#status').getAttribute('data-code'), `${code}`);
      assert.equal(await popup.locator('#scan').isDisabled(), false);
      assert.equal(await popup.locator('#scan').textContent(), 'Retry connection');
      assert.match(await popup.locator('#status-detail').textContent(), /Retry connection/);
      assert.equal(await popup.locator('#playlist-name').textContent(), 'Playlist unavailable');
    }

    // Not being on a playlist is not a failure: a neutral state with nothing to retry.
    await open('duplicates', '/us/browse');
    await popup.getByRole('heading', { name: 'Open a playlist', exact: true }).waitFor();
    assert.match(await popup.locator('#status-detail').textContent(), /^Open a playlist on music\.apple\.com, then open the extension again\.$/);
    assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
    assert.doesNotMatch(await popup.locator('#status').innerText(), /Error code/);
    assert.equal(await popup.locator('#scan').isVisible(), false);
    assert.equal(await popup.locator('#playlist-name').textContent(), 'No playlist open');
    assert.equal(await popup.getByRole('button', { name: /Retry|Scan/ }).count(), 0);
    await assertAccessible(popup, `${apiMode} non-playlist state`);
    console.log(`PASS (${apiMode}): sign-in, unavailable MusicKit, and non-playlist states`);

    await open('unavailable');
    await popup.getByRole('heading', { name: 'Could not connect' }).waitFor();
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await popup.getByRole('button', { name: 'Retry connection' }).click();
    await popup.getByRole('heading', { name: 'Ready to scan this playlist' }).waitFor();
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');

    await open('network');
    await scan();
    await apple.evaluate(() => { window.scenario = 'duplicates'; });
    await scan();
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    await openSongRows();
    assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');

    await open('unknown');
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Nothing could be checked');
    // The summary line already says the songs were skipped; no second note repeats it.
    assert.match(await popup.locator('#status-detail').textContent(), /^245 songs had no Apple Music ID, so repeats could not be checked\.\nScanned [^\n]+\.$/);
    assert.equal(await popup.locator('#scan').textContent(), 'Scan again');

    await open('noMarker');
    await scan();
    assert.match(await popup.locator('#scan-notes').textContent(), /edits that keep the song count the same cannot be detected/);

    // Over the limit is known when the popup connects, so it never offers a scan that cannot work.
    await open('huge');
    await popup.getByRole('heading', { name: 'Playlist too large to scan', exact: true }).waitFor();
    // Nothing was scanned at connect, so the message cannot claim partial results.
    assert.equal(await popup.locator('#status-detail').textContent(), 'This playlist is larger than the extension can scan.');
    const errorTitleSize = Number.parseFloat(await popup.locator('#status-title').evaluate(el => getComputedStyle(el).fontSize));
    assert.ok(errorTitleSize >= 16 && errorTitleSize <= 18);
    assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
    assert.doesNotMatch(await popup.locator('#status').innerText(), /Error code/);
    assert.equal(await popup.locator('#scan').isVisible(), false);
    assert.equal(await popup.locator('#playlist-name').textContent(), '<img src=x onerror=alert(1)> My playlist');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal((await apple.evaluate(() => window.requests)).filter(path => path.includes('/tracks?')).length, 0);
    await assertAccessible(popup, `${apiMode} over-limit state`);

    // A limit hit during a scan (no total known up front) is a real failure, and retrying cannot help.
    await open('coverage');
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    await apple.evaluate(() => { window.scenario = 'huge'; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
    assert.equal(await popup.locator('#status').getAttribute('data-error'), 'true');
    assert.equal(await popup.locator('#status-detail').textContent(), 'This playlist is larger than the extension can scan. No partial results were kept.');
    assert.equal(await popup.locator('#status').getAttribute('data-code'), 'LIMIT');
    assert.equal(await popup.locator('#scan').isVisible(), false);
    assert.equal(await popup.evaluate(() => document.activeElement?.id), 'status-title');

    await open('lateFailure');
    await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
    await apple.evaluate(() => { window.fixtureDelay = 700; });
    await popup.locator('#scan').click();
    // Cancel after a track request has started, not just the initial metadata.
    await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')), null, { polling: 50 });
    const startedCancel = Date.now();
    await popup.getByRole('button', { name: 'Cancel scan', exact: true }).click();
    await popup.getByRole('heading', { name: 'Scan cancelled', exact: true }).waitFor();
    assert.ok(Date.now() - startedCancel < 1000, 'Cancellation should not wait for the API timeout');
    assert.equal(await popup.locator('#cancel').isVisible(), false);
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    await apple.evaluate(() => { window.scenario = 'duplicates'; window.fixtureDelay = 25; });
    await scan();
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    // Wait for the deliberately non-abortable legacy request to reject. Its late
    // rejection must not overwrite the new scan or cause an unhandled exception.
    await apple.waitForFunction(() => window.lateFailures > 0);
    assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
    await openSongRows();
    assert.equal(plain(await popup.locator('.positions').textContent()), 'Reference copy #1 Later copies #101 · #245');
    if (apiMode === 'v3') assert.ok(await apple.evaluate(() => window.abortedRequests > 0));
    console.log(`PASS (${apiMode}): consistency warning, huge playlist refusal, prompt cancellation, late failure isolation and successful rescan`);

    await open('duplicates');
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    await apple.evaluate(() => { window.fixtureDelay = 200; });
    assert.equal(await popup.locator('#pop-out').isVisible(), true);
    await popup.locator('#scan').click();
    // Popping out during the scan would close this popup and abort the scan.
    await popup.waitForFunction(() => !document.querySelector('#cancel').hidden);
    assert.equal(await popup.locator('#pop-out').isVisible(), true);
    assert.equal(await popup.locator('#pop-out').isDisabled(), true);
    await popup.waitForFunction(() => document.querySelector('#scan-progress').value === 100);
    assert.equal(await popup.locator('#scan').isDisabled(), true);
    assert.equal(await popup.locator('#scan-progress').getAttribute('max'), '245');
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
    assert.equal(await popup.locator('#scan-progress').isVisible(), false);
    assert.equal(await popup.locator('#pop-out').isVisible(), true);

    await open('coverage');
    await scan();
    await resizePopup(popup, { width: 320, height: 480 });
    assert.match(await popup.locator('#coverage-note').textContent(), /1 song was skipped, so some repeats may be missing\./);
    assert.match(await popup.locator('#scan-notes').textContent(), /Apple Music gave no song total/);
    assert.doesNotMatch(await popup.locator('#scan-notes').textContent(), /no Apple Music ID/);
    await popup.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedResults = text; } },
      });
    });
    await popup.locator('#copy-cleanup').click();
    await popup.waitForFunction(() => Boolean(window.__copiedResults));
    assert.match(await popup.evaluate(() => window.__copiedResults), /1 song was skipped, so some repeats may be missing\./);
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.ok(await popup.locator('.song-details > summary').evaluate(el => el.clientHeight >= 44), 'collapsed song remains a usable tap target');
    // A clamped playlist name is a toggle for keyboard and touch, not only a mouse tooltip.
    const nameBox = popup.locator('#playlist-name');
    assert.equal(await nameBox.getAttribute('role'), 'button');
    assert.equal(await nameBox.getAttribute('aria-expanded'), 'false');
    const clamped = await nameBox.evaluate(el => el.scrollHeight > el.clientHeight + 1);
    assert.equal(clamped, true, 'the long name is cut off before it is expanded');
    await nameBox.focus();
    await popup.keyboard.press('Enter');
    assert.equal(await nameBox.getAttribute('aria-expanded'), 'true');
    assert.equal(await nameBox.evaluate(el => el.scrollHeight <= el.clientHeight + 2), true, 'the whole name is visible');
    await popup.keyboard.press(' ');
    assert.equal(await nameBox.getAttribute('aria-expanded'), 'false');
    await resizePopup(popup, { width: 380, height: 640 });
    assert.equal(await popup.locator('#playlist-name').getAttribute('role'), 'button', 'a clamped name stays a toggle at 380px');

    await open('many');
    await scan();
    assert.match(await popup.locator('#status-detail').textContent(), /1,200 repeated songs/);
    assert.equal(await popup.locator('#duplicate-list li').count(), 50);
    const firstSong = popup.locator('.song-details').first();
    await firstSong.locator('summary').click();
    assert.equal(await popup.locator('.copy-count').count(), 0);
    assert.equal(await popup.locator('.row-positions').first().textContent(), '#1 · #1,201');
    assert.match(await popup.locator('.extras').first().textContent(), /^Later cop(?:y|ies) #/);
    await firstSong.locator('summary').click();
    assert.equal(await firstSong.evaluate(el => el.open), false);
    assert.equal(await popup.locator('#show-more').textContent(), 'Show 50 more songs');
    assert.equal(await popup.locator('#show-all').textContent(), 'Show all 1,200');
    assert.equal(await popup.locator('#show-all').getAttribute('aria-label'), 'Show all 1,200 repeated songs');
    // Cleanup actions cover every match, not only the 50 rows drawn so far.
    assert.equal(await popup.locator('#copy-cleanup').textContent(), 'Copy cleanup list');
    assert.equal(await popup.locator('#copy-cleanup').getAttribute('aria-label'), 'Copy cleanup list for 1,200 songs');
    assert.equal(await popup.locator('#download-cleanup').textContent(), 'Download CSV');
    assert.equal(await popup.locator('#download-cleanup').getAttribute('aria-label'), 'Download CSV for 1,200 songs');
    assert.equal(await popup.locator('#toggle-details').isVisible(), true);
    assert.equal(await popup.locator('#toggle-details').textContent(), 'Expand all');
    await popup.locator('#toggle-details').click();
    assert.equal(await popup.locator('#toggle-details').textContent(), 'Collapse all');
    assert.equal(await popup.locator('#duplicate-list details.song-details[open]').count(), 50);
    await popup.locator('#toggle-details').click();
    assert.equal(await popup.locator('#toggle-details').textContent(), 'Expand all');
    assert.equal(await popup.locator('#duplicate-list details.song-details[open]').count(), 0);
    // The result and primary action lead; three collapsed song rows still fit in the popup.
    const compact = await popup.evaluate(() => {
      window.scrollTo(0, 0);
      const rows = [...document.querySelectorAll('#duplicate-list li')];
      return { firstRowTop: rows[0].getBoundingClientRect().top, oneLineRow: rows[1].getBoundingClientRect().height,
        complete: rows.filter(row => row.getBoundingClientRect().bottom <= innerHeight).length,
        oneLine: rows[1].querySelector('.song').getBoundingClientRect().height < 24 };
    });
    // Leave room for the headline and scan button while keeping songs above the fold.
    assert.ok(compact.firstRowTop <= 420, `first row starts at ${compact.firstRowTop}px`);
    assert.ok(compact.oneLine && compact.oneLineRow <= 76, `a one-line row is ${compact.oneLineRow}px tall`);
    assert.ok(compact.complete >= 3, `${compact.complete} complete rows fit in the viewport`);
    await assertAccessible(popup, `${apiMode} many results`);
    assert.match(await popup.locator('#status-detail').textContent(), /1,200 extra copies/);
    assert.equal(await popup.locator('#status-detail').textContent(), '2,400 songs checked · 1,200 repeated songs · 1,200 extra copies');
    // Different songs that share a title and artist say so, and show the Apple Music ID that tells them apart.
    await popup.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async text => { window.__copiedResults = text; } },
      });
    });
    await fillSearch(popup, 'Numb');
    assert.equal(await popup.locator('#duplicate-list li').count(), 3);
    await openSongRows();
    assert.deepEqual(await popup.locator('.lookalike').allTextContents(), [
      'Different Apple Music songs with the same title and artist · ID 1000',
      'Different Apple Music songs with the same title and artist · ID 1100',
      'Different Apple Music songs with the same title and artist · ID 1244',
    ]);
    assert.match(await popup.locator('#results-scope').textContent(), /3 of 1,200 matching/);
    assert.equal(await popup.locator('#copy-cleanup').getAttribute('aria-label'), 'Copy cleanup list for 3 matching songs');
    assert.equal(await popup.locator('#download-cleanup').getAttribute('aria-label'), 'Download CSV for 3 matching songs');
    assert.match(await popup.locator('#cleanup-note').textContent(), /Matching songs only/);
    await popup.locator('#copy-cleanup').click();
    await popup.waitForFunction(() => document.querySelector('#results-feedback').textContent === 'Copied cleanup list for 3 songs.');
    const filteredCopy = await popup.evaluate(() => window.__copiedResults);
    assert.equal(filteredCopy.trim().split('\n').filter(line => /^Numb — /.test(line)).length, 3);
    assert.match(filteredCopy, /Filtered cleanup list: 3 of 1,200 repeated songs\./);
    // Feedback about this filtered list must not outlive it, or "Copied 3 songs" would sit above an empty or full list.
    await fillSearch(popup, 'no such song');
    assert.equal(await popup.locator('#results-feedback').textContent(), '');
    await fillSearch(popup, 'Numb');
    // The result title carries counts; in the narrowest pop-out window it must
    // wrap instead of clipping the matching total behind an ellipsis.
    await resizePopup(popup, { width: 240, height: 480 });
    const titleFit = await popup.locator('#results-scope').evaluate(el => ({
      client: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight,
      text: el.textContent,
    }));
    assert.match(titleFit.text, /3 of 1,200 matching/);
    assert.ok(titleFit.scroll <= titleFit.client + 1, 'title must not be horizontally clipped');
    await resizePopup(popup, { width: 380, height: 640 });
    await fillSearch(popup, 'no such song');
    assert.equal(await popup.locator('#duplicate-list li').count(), 0);
    assert.equal(await popup.locator('#results-empty').isVisible(), true);
    await fillSearch(popup, '');
    assert.equal(await popup.locator('#duplicate-list li').count(), 50);
    await openOptions();
    await popup.locator('#results-sort').selectOption('artist');
    assert.equal(await popup.locator('.song').first().textContent(), 'Song 1');
    await openOptions();
    await popup.locator('#results-sort').selectOption('playlist');
    assert.equal(await popup.locator('.song').first().textContent(), 'Numb');
    await popup.locator('#show-more').click();
    assert.equal(await popup.locator('#duplicate-list li').count(), 100);
    assert.equal(await popup.locator('#results-scroll').evaluate(el => el.contains(document.activeElement)), true);
    // The dark palette must keep names, references and text contrast valid too.
    await popup.emulateMedia({ colorScheme: 'dark' });
    await assertAccessible(popup, `${apiMode} dark results`);
    await popup.emulateMedia({ colorScheme: 'light' });
    // Same popup structure at constrained sizes, in both native color schemes.
    for (const colorScheme of ['light', 'dark']) {
      await popup.emulateMedia({ colorScheme });
      for (const viewport of [{ width: 380, height: 600 }, { width: 320, height: 480 }, { width: 300, height: 300 }]) {
        await resizePopup(popup, viewport);
        await popup.evaluate(() => window.scrollTo(0, 0));
        const layout = await popup.evaluate(() => {
          const root = document.scrollingElement;
          const area = document.querySelector('#results-scroll');
          return { documentScrolls: root.scrollHeight > root.clientHeight,
            horizontalOverflow: root.scrollWidth > root.clientWidth,
            innerOverflow: getComputedStyle(area).overflowY,
            resultsHeight: area.clientHeight };
        });
        assert.equal(layout.documentScrolls, true);
        assert.equal(layout.horizontalOverflow, false);
        assert.equal(layout.innerOverflow, 'visible');
        assert.ok(layout.resultsHeight > 100);
        // Real wheel input must reach the document, including a 300px-high popup.
        await popup.mouse.move(viewport.width / 2, viewport.height / 2);
        await popup.mouse.wheel(0, 400);
        await popup.waitForFunction(() => window.scrollY > 0);
        await popup.locator('.song-details > summary').last().scrollIntoViewIfNeeded();
        assert.equal(await popup.locator('.song-details > summary').last().evaluate(el => {
          const rect = el.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= innerHeight;
        }), true, 'the last song row is reachable by document scrolling');
        await popup.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        // scrollHeight/scrollTop round to CSS pixels while DOM rectangles retain fractions.
        assert.equal(await popup.evaluate(() => window.scrollY + innerHeight >= document.documentElement.scrollHeight - 1), true, 'the document bottom is reachable');
        await captureEvidence(popup, `popup-${colorScheme}-${viewport.width}.png`);
      }
    }
    await resizePopup(popup, { width: 380, height: 640 });
    await popup.emulateMedia({ colorScheme: 'light' });
    // Render the remaining batches inside the page so the measurement covers DOM
    // work rather than Playwright round trips. The generous bound only catches a
    // pathological regression; the exact rendered count is the real assertion.
    // One activation of "Show all" reaches the last group; the click includes the forced layout of
    // scrollIntoView, so the number covers real DOM and layout work.
    const showAllMs = await popup.evaluate(() => {
      const button = document.querySelector('#show-all');
      const started = performance.now();
      button.click();
      return performance.now() - started;
    });
    assert.equal(await popup.locator('#duplicate-list li').count(), 1200);
    assert.equal(await popup.locator('#show-all').isVisible(), false);
    assert.equal(await popup.locator('#show-more').isVisible(), false);
    assert.equal(await popup.evaluate(() => [...document.querySelectorAll('#duplicate-list li')].indexOf(document.activeElement)), 100,
      'focus moves to the first newly shown row');
    const bulkDetails = await popup.evaluate(async () => {
      const list = document.querySelector('#duplicate-list');
      const query = list.querySelectorAll;
      let rowQueries = 0;
      list.querySelectorAll = function (selector) {
        if (selector === 'details.song-details') rowQueries++;
        return query.call(this, selector);
      };
      try {
        const toggle = document.querySelector('#toggle-details');
        toggle.click();
        await new Promise(resolve => list.lastElementChild.querySelector('details').addEventListener('toggle', resolve, { once: true }));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const opened = query.call(list, 'details[open]').length;
        const expandQueries = rowQueries;
        toggle.click();
        return { opened, expandQueries };
      } finally {
        delete list.querySelectorAll;
      }
    });
    console.log(`Bulk details (${apiMode}): ${bulkDetails.opened} open rows, ${bulkDetails.expandQueries} full row queries`);
    assert.equal(bulkDetails.opened, 1200);
    assert.ok(bulkDetails.expandQueries <= 8, 'bulk details must coalesce row queries across toggle events');
    await popup.locator('.song-details').last().locator('summary').click();
    assert.equal(plain(await popup.locator('.positions').last().textContent()), 'Reference copy #1,200 Later copy #2,400');
    assert.equal(await popup.locator('#results-feedback').textContent(), '', 'revealing a batch does not cover rows with a toast');
    // Generous bound: real renders are ~75-100ms, but shared CPU has measured 700ms+ on an identical build.
    assert.ok(showAllMs < 500, `Showing all 1,200 groups took ${showAllMs.toFixed(0)}ms`);
    console.log(`Render timing (${apiMode}): Show all drew 1,100 additional groups in one activation in ${showAllMs.toFixed(0)}ms`);
    // The controls stay reachable from the end of the list: they stick to the top of the viewport.
    await popup.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert.equal(await popup.locator('#results-controls').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 24 && rect.bottom <= innerHeight;
    }), true, 'search, sort, Copy and CSV remain in view at the end of 1,200 rows');
    await openSettings();
    assert.equal(await popup.locator('#clear-results').isVisible(), true, 'Clear results is available in Settings');
    await popup.locator('#settings > summary').click();
    await popup.evaluate(() => window.scrollTo(0, 0));

    // Search responsiveness: a burst of keystrokes must not rebuild the whole
    // list once per character. Count replaceChildren calls on #duplicate-list
    // while typing eight characters; the debounce renders once immediately and
    // once after typing stops, not eight times.
    await popup.evaluate(() => {
      const resultList = document.querySelector('#duplicate-list');
      window.__listRebuilds = 0;
      window.__originalReplaceChildren = Element.prototype.replaceChildren;
      Element.prototype.replaceChildren = function (...nodes) {
        if (this === resultList) window.__listRebuilds++;
        return window.__originalReplaceChildren.apply(this, nodes);
      };
    });
    await popup.locator('#results-search').focus();
    await popup.evaluate(() => {
      const input = document.querySelector('#results-search');
      for (const character of 'abcdefgh') {
        input.value += character;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, data: character, inputType: 'insertText' }));
      }
    });
    await popup.waitForFunction(() => window.__listRebuilds >= 2);
    const listRebuilds = await popup.evaluate(() => {
      Element.prototype.replaceChildren = window.__originalReplaceChildren;
      return window.__listRebuilds;
    });
    assert.equal(listRebuilds, 2, 'one typing burst must render on the first and last keystrokes only');
    console.log(`Search debounce (${apiMode}): eight characters rebuilt the list ${listRebuilds} time(s)`);
    await fillSearch(popup, '');

    await open('fiftyOne');
    await scan();
    assert.equal(await popup.locator('#duplicate-list li').count(), 51);
    assert.equal(await popup.locator('#show-more').isVisible(), false);

    await open('oneGroup');
    await scan();
    assert.equal(await popup.locator('#duplicate-list li').count(), 1);
    assert.match(await popup.locator('#status-detail').textContent(), /6,000 songs checked · 1 repeated song · 5,999 extra copies/);
    await openSongRows();
    assert.match(plain(await popup.locator('.positions').textContent()), /· \+5,950 more$/);
    assert.equal(await popup.getByRole('button', { name: 'Show all 6,000 positions' }).isVisible(), true);
    const heights = await popup.evaluate(() => document.scrollingElement.scrollHeight);
    assert.equal(await popup.locator('.more-positions').getAttribute('aria-expanded'), 'false');
    const expandMs = await popup.evaluate(() => {
      const button = document.querySelector('.more-positions');
      button.focus();
      const started = performance.now();
      button.click();
      return performance.now() - started;
    });
    assert.ok(expandMs < 150, `Expanding 6,000 positions took ${expandMs.toFixed(0)}ms`);
    console.log(`Render timing (${apiMode}): expanding 6,000 positions took ${expandMs.toFixed(0)}ms`);
    // A huge group expands into a bounded, focusable region and keeps the toggle
    // focused, so a 6,000-position list cannot grow the document by thousands of
    // pixels or drop keyboard focus onto the body when the button is replaced.
    assert.equal(await popup.getByRole('button', { name: 'Show fewer positions' }).getAttribute('aria-expanded'), 'true');
    assert.equal(await popup.evaluate(() => document.activeElement?.classList.contains('more-positions')), true);
    assert.equal(await popup.locator('.positions').getAttribute('role'), 'group');
    assert.match(await popup.locator('.positions').getAttribute('aria-label'), /^All playlist positions for /);
    const expandedBox = await popup.locator('.positions').evaluate(el => ({
      client: el.clientHeight, scroll: el.scrollHeight, tabIndex: el.tabIndex,
    }));
    assert.equal(expandedBox.tabIndex, 0);
    assert.ok(expandedBox.client > 0 && expandedBox.client < 200, 'position list stays compact');
    assert.ok(expandedBox.scroll > expandedBox.client, 'full position list is scrollable');
    assert.doesNotMatch(await popup.locator('.positions').textContent(), /more/);
    assert.match(await popup.locator('.positions').textContent(), /6,000$/);
    const expandedHeight = await popup.evaluate(() => document.scrollingElement.scrollHeight);
    assert.ok(expandedHeight - heights < 100, 'expanded group must not add thousands of pixels');
    await captureEvidence(popup, 'ui-one-group-expanded.png');
    await popup.locator('.positions').focus();
    await popup.keyboard.press('PageDown');
    await popup.waitForFunction(() => document.querySelector('.positions').scrollTop > 0);
    assert.ok(await popup.locator('.positions').evaluate(el => el.scrollTop) > 0, 'position list scrolls from the keyboard');
    await openSongRows();
    await popup.getByRole('button', { name: 'Show fewer positions' }).click();
    assert.equal(await popup.locator('.more-positions').getAttribute('aria-expanded'), 'false');
    assert.equal(await popup.locator('.positions').getAttribute('tabindex'), null);
    assert.match(plain(await popup.locator('.positions').textContent()), /· \+5,950 more$/);
    await openSongRows();
    assert.equal(await popup.getByRole('button', { name: 'Show all 6,000 positions' }).isVisible(), true);

    console.log(`PASS (${apiMode}): reconnect, failed-scan recovery, unknown identity coverage, numeric progress, 2,400 tracks / 1,200 groups in batches, singular remaining batch, keyboard focus, document scrolling with real wheel input at three sizes (including 300px high) and both color schemes`);
  }

  // Theme control: system default, explicit choice beats the OS, and the choice persists.
  await popup.emulateMedia({ colorScheme: 'light' });
  await popup.goto(popupUrl);
  await popup.waitForSelector('#theme-choice', { state: 'attached' });
  await openSettings();
  const themeState = () => popup.evaluate(() => ({
    attr: document.documentElement.getAttribute('data-theme'),
    bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
    choice: document.querySelector('#theme-choice').value,
    stored: localStorage.getItem('amdf:theme:v1'),
  }));
  let theme = await themeState();
  assert.equal(theme.attr, 'auto');
  assert.equal(theme.choice, 'auto');
  assert.equal(theme.bg, '#f6f7f9');
  await popup.locator('#theme-choice').selectOption('light');
  theme = await themeState();
  assert.equal(theme.attr, 'light');
  assert.equal(theme.stored, 'light');
  assert.equal(theme.bg, '#f6f7f9');
  await popup.locator('#theme-choice').selectOption('dark');
  theme = await themeState();
  assert.equal(theme.attr, 'dark');
  assert.equal(theme.stored, 'dark');
  assert.equal(theme.bg, '#0f1419');
  assert.equal(await popup.getByRole('combobox', { name: 'Theme', exact: true }).inputValue(), 'dark');
  // Explicit dark survives a reload and still wins on a light operating system.
  await popup.emulateMedia({ colorScheme: 'light' });
  await popup.goto(popupUrl);
  await popup.waitForSelector('#theme-choice', { state: 'attached' });
  await openSettings();
  assert.equal((await themeState()).bg, '#0f1419');
  // Back to Auto, which then follows the system live in both directions.
  await popup.locator('#theme-choice').selectOption('auto');
  theme = await themeState();
  assert.equal(theme.attr, 'auto');
  assert.equal(theme.stored, 'auto');
  assert.equal(theme.bg, '#f6f7f9');
  await popup.emulateMedia({ colorScheme: 'dark' });
  assert.equal((await themeState()).bg, '#0f1419');
  await popup.emulateMedia({ colorScheme: 'light' });
  assert.equal((await themeState()).bg, '#f6f7f9');
  console.log('PASS: theme control defaults to Auto, explicit Light/Dark overrides the system, persists across reloads, and Auto follows the system live');

  // Large cached-scan restore: a 50,000-track / 25,000-group result set is the
  // maximum the extension can retain. Measure the first paint only; rendering
  // every batch is already covered above.
  scenarioCount++;
  const cachedGroups = Array.from({ length: 25_000 }, (_, index) => ({
    identity: `catalog:${index}`,
    name: `Cached song ${index}`,
    artist: 'Cached artist',
    positions: [index * 2 + 1, index * 2 + 2],
    copies: 2,
    extraCopies: 1,
  }));
  const cachedScan = {
    version: 1, playlistId: 'p.fixture', playlistName: 'Cached 50k playlist',
    scannedAt: Date.now(), groups: cachedGroups, unidentified: 0, totalTracks: 50_000,
    countVerified: true, modificationChecked: true, notes: 'Cached fixture data.',
    modified: '2026-10-23T00:00:00Z', revision: null,
  };
  await popup.evaluate(scan => localStorage.setItem('amdf:last-scan:v1', JSON.stringify(scan)), cachedScan);
  const restoreStarted = Date.now();
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => document.querySelectorAll('#duplicate-list li').length === 50, null, { timeout: 45_000 });
  const restoreMs = Date.now() - restoreStarted;
  assert.match(await popup.locator('#results-scope').textContent(), /50 of 25,000 shown/);
  assert.equal(await popup.locator('#show-more').isVisible(), true);
  assert.equal(await popup.locator('#show-all').textContent(), 'Show next 2,000');
  assert.ok(restoreMs < 10_000, `Restoring a 25,000-group cache took ${restoreMs}ms`);
  console.log(`Render timing: restoring a 25,000-group cached scan and painting the first 50 took ${restoreMs}ms`);
  await popup.evaluate(() => localStorage.clear());
  await popup.goto(popupUrl + '?reset=1');
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);


  // Long, mixed-script, empty-artist and 6,000-position metadata renders as
  // text without horizontal overflow, keeps each name's own direction, and
  // gives the one repeated position list a bounded, keyboard-reachable view.
  await apple.evaluate(() => {
    window.scenario = 'duplicates';
    window.apiMode = 'legacy';
    window.fixtureDelay = 25;
    history.replaceState({}, '', '/us/library/playlist/p.fixture');
  });
  await popup.goto(popupUrl + '?reset=1');
  const longScan = {
    version: 1,
    playlistId: 'p.fixture',
    playlistName: 'Road trip — 日本語, العربية, e\u0301moji 🎧 and a very long playlist name that keeps going',
    scannedAt: Date.now(),
    groups: [
      { identity: 'catalog:101', name: 'Numb', artist: 'Linkin Park', positions: [1, 2, 3], copies: 3, extraCopies: 2 },
      { identity: 'catalog:102', name: '超長い曲名 '.repeat(14).trim(), artist: 'アーティスト名 '.repeat(8).trim(),
        positions: Array.from({ length: 6000 }, (_, index) => index + 4), copies: 6000, extraCopies: 5999 },
      { identity: 'catalog:103', name: 'עברית עם מילים ארוכות מאוד ושם שאפשר לקרוא', artist: 'אמן', positions: [6004, 6005], copies: 2, extraCopies: 1 },
      { identity: 'catalog:104', name: 'Zero\u200bWidth\u200bName\u200bWith\u200bMarks\u200bAnd\u200bA\u200bReally\u200bLong\u200bUnbroken\u200bToken',
        artist: '𝕬𝖗𝖙𝖎𝖘𝖙 𝖂𝖎𝖙𝖍 𝕱𝖆𝖓𝖈𝖞 𝖀𝖓𝖎𝖈𝖔𝖉𝖊', positions: [6006, 6007], copies: 2, extraCopies: 1 },
      { identity: 'catalog:105', name: 'A'.repeat(300), artist: '', positions: [6008, 6009], copies: 2, extraCopies: 1 },
    ],
    unidentified: 0,
    totalTracks: 12000,
    countVerified: true,
    modificationChecked: true,
    notes: 'Cached fixture data.',
    modified: '2026-10-23T00:00:00Z',
  };
  await popup.evaluate(cache => localStorage.setItem('amdf:last-scan:v1', JSON.stringify(cache)), longScan);
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#duplicate-list li').count(), 5);
  await openSongRows();
  const unusual = await popup.evaluate(() => ({
    dirs: [...document.querySelectorAll('.song')].map(el => el.getAttribute('dir')),
    directions: [...document.querySelectorAll('.song')].map(el => getComputedStyle(el).direction),
    artistCounts: [...document.querySelectorAll('#duplicate-list li')].map(li => li.querySelectorAll('.artist').length),
    copyLabels: [...document.querySelectorAll('.copy-group')].map(el => el.getAttribute('aria-label')),
    scrollWidth: document.scrollingElement.scrollWidth,
    clientWidth: document.scrollingElement.clientWidth,
    unsafeElements: document.querySelectorAll('#duplicate-list img, #duplicate-list script').length,
  }));
  assert.deepEqual(unusual.dirs, ['auto', 'auto', 'auto', 'auto', 'auto']);
  assert.equal(unusual.directions[1], 'ltr');
  assert.equal(unusual.directions[2], 'rtl');
  assert.deepEqual(unusual.artistCounts, [1, 1, 1, 1, 0]);
  assert.match(unusual.copyLabels[4], /^Copy details for A+$/);
  assert.ok(unusual.copyLabels.every(label => !/ by $/.test(label)));
  assert.equal(unusual.scrollWidth, unusual.clientWidth);
  assert.equal(unusual.unsafeElements, 0);
  // The result title wraps rather than clipping when the pop-out is narrow.
  await resizePopup(popup, { width: 240, height: 640 });
  await fillSearch(popup, 'numb');
  const longTitle = await popup.locator('#results-scope').evaluate(el => ({
    client: el.clientWidth, scroll: el.scrollWidth, height: el.clientHeight, text: el.textContent,
  }));
  assert.match(longTitle.text, /1 of 5 matching/);
  assert.ok(longTitle.scroll <= longTitle.client + 1);
  await fillSearch(popup, '');
  await popup.evaluate(() => window.scrollTo(0, 0));
  await captureEvidence(popup, 'ui-long-300.png', { fullPage: true });
  await resizePopup(popup, { width: 380, height: 640 });
  await popup.evaluate(() => window.scrollTo(0, 0));
  await openSettings();
  await popup.locator('#theme-choice').selectOption('light');
  assert.equal(await popup.evaluate(() => document.documentElement.dataset.theme), 'light');
  await captureEvidence(popup, 'ui-long-light.png', { fullPage: true });
  await popup.locator('#theme-choice').selectOption('dark');
  assert.equal(await popup.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await captureEvidence(popup, 'ui-long-dark.png', { fullPage: true });
  await popup.locator('#theme-choice').selectOption('auto');
  assert.equal(await popup.evaluate(() => document.documentElement.dataset.theme), 'auto');
  await popup.locator('#settings > summary').click();
  await openSongRows();

  // Text, control borders and the focus ring keep >= 4.5:1 / 3:1 contrast in
  // both themes, including the themed placeholder that native inputs otherwise
  // leave at a fixed gray that is too dim on the dark surface.
  const setTheme = async expected => {
    await openSettings();
    await popup.locator('#theme-choice').selectOption(expected);
    assert.equal(await popup.evaluate(() => document.documentElement.dataset.theme), expected);
  };
  const contrast = () => popup.evaluate(() => {
    const parse = value => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
    const channel = value => { value /= 255; return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4; };
    const luminance = rgb => 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
    const ratio = (first, second) =>
      (Math.max(luminance(first), luminance(second)) + 0.05) / (Math.min(luminance(first), luminance(second)) + 0.05);
    const background = node => {
      for (let current = node; current; current = current.parentElement) {
        const value = getComputedStyle(current).backgroundColor;
        if (!/^rgba\(0, 0, 0, 0\)$|^transparent$/.test(value)) return parse(value);
      }
      return [255, 255, 255];
    };
    const text = (selector, pseudo = null) => {
      const node = document.querySelector(selector);
      return ratio(parse(getComputedStyle(node, pseudo).color), background(node));
    };
    const page = background(document.body);
    const probe = document.createElement('span');
    probe.style.color = 'var(--blue)';
    document.body.append(probe);
    const focusColor = parse(getComputedStyle(probe).color);
    probe.remove();
    const outline = selector => {
      const node = document.querySelector(selector);
      return ratio(parse(getComputedStyle(node).borderTopColor), background(node));
    };
    return {
      muted: text('#status-detail'),
      placeholder: text('#results-search', '::placeholder'),
      positions: text('.positions'),
      extras: text('.extras'),
      keep: text('.keep'),
      copy: text('.copy-group'),
      button: ratio(parse(getComputedStyle(document.querySelector('#scan')).color),
        parse(getComputedStyle(document.querySelector('#scan')).backgroundColor)),
      controlBorder: ratio(parse(getComputedStyle(document.querySelector('#results-search')).borderTopColor), page),
      themeToggleBorder: outline('#theme-choice'),
      copyBorder: outline('.copy-group'),
      clearBorder: outline('#clear-results'),
      focusRing: ratio(focusColor, page),
    };
  });
  for (const theme of ['light', 'dark']) {
    await setTheme(theme);
    const values = await contrast();
    for (const key of ['muted', 'placeholder', 'positions', 'extras', 'keep', 'copy', 'button']) {
      assert.ok(values[key] >= 4.5, `${theme} ${key} contrast ${values[key].toFixed(2)}:1`);
    }
    for (const key of ['controlBorder', 'themeToggleBorder', 'clearBorder']) {
      assert.ok(values[key] >= 3, `${theme} ${key} contrast ${values[key].toFixed(2)}:1`);
    }
    assert.ok(values.focusRing >= 3, `${theme} focus ring contrast ${values.focusRing.toFixed(2)}:1`);
  }
  await setTheme('auto');
  // Forced-colors strips control backgrounds; both outlined actions keep a visible system border.
  await popup.emulateMedia({ forcedColors: 'active' });
  const highContrast = await popup.evaluate(() => {
    const border = selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return { width: style.borderTopWidth, style: style.borderTopStyle };
    };
    return { scan: border('#scan'), clear: border('#clear-results') };
  });
  for (const action of [highContrast.scan, highContrast.clear]) {
    assert.equal(action.style, 'solid');
    assert.ok(parseFloat(action.width) >= 1);
  }
  assert.equal(highContrast.scan.width, '1px', 'the demoted scan action keeps the 1px forced-colors outline');
  assert.equal(highContrast.clear.width, '1px', 'a secondary action keeps the 1px forced-colors outline');
  await captureEvidence(popup, 'ui-forced-colors.png', { fullPage: true });
  await popup.emulateMedia({ forcedColors: 'none' });
  console.log('PASS: long/mixed-script names wrap without overflow or unsafe markup, RTL names keep direction, empty artists are skipped, and text/placeholder/controls/focus contrast passes in both themes with a forced-colors boundary');

  // Pop-out windows are matched to their source tab through the extension views
  // they host: the same tab focuses its own window, another tab gets a new one.
  await apple.evaluate(() => {
    window.scenario = 'duplicates';
    history.replaceState({}, '', '/us/library/playlist/p.fixture');
  });
  await popup.goto(popupUrl + '?reset=1');
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#pop-out').isVisible(), true);
  assert.equal(await popup.locator('#focus-playlist').isVisible(), false, 'the toolbar popup is already on the playlist tab');
  await popup.locator('#pop-out').click();
  const created = await popup.evaluate(() => window.__createdWindow);
  assert.ok(created, 'pop-out should create a window');
  assert.match(created.url, /popup\.html\?tab=1$/);
  assert.equal(created.width, 400);
  assert.equal(created.height, 560);
  const createdId = await popup.evaluate(() => window.__createdWindowId);
  // A second pop-out click focuses the window already open for this tab.
  await popup.evaluate(() => localStorage.removeItem('amdf:test:updatedWindow'));
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:test:updatedWindow'));
  assert.equal(await popup.evaluate(() => window.__createCount), 1, 'two clicks must create only one window');
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedWindow'))),
    { id: createdId, info: { focused: true } });
  assert.equal(await popup.evaluate(() => window.__getViewsUsed || 0), 0,
    'current Chrome uses runtime.getContexts instead of the deprecated view API');
  // Chrome 111-115 has no runtime.getContexts; the deprecated view API remains the fallback.
  await popup.evaluate(() => {
    delete window.chrome.runtime.getContexts;
    localStorage.removeItem('amdf:test:updatedWindow');
  });
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:test:updatedWindow'));
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedWindow'))),
    { id: createdId, info: { focused: true } });
  assert.ok(await popup.evaluate(() => window.__getViewsUsed > 0), 'the pre-116 fallback inspects extension views');
  // Reopening the toolbar popup is a new JS context; live windows are still found.
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#pop-out').hidden);
  await popup.evaluate(() => localStorage.removeItem('amdf:test:updatedWindow'));
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:test:updatedWindow'));
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:test:createCount')), '1',
    'a new popup session must not create another window');
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedWindow'))),
    { id: createdId, info: { focused: true } });
  // Clicking from another tab opens that tab's own window instead of focusing this one.
  await popup.evaluate(() => localStorage.setItem('amdf:test:activeTab', '2'));
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#pop-out').hidden);
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => window.__createCount === 2);
  assert.match(await popup.evaluate(() => window.__createdWindow.url), /popup\.html\?tab=2$/,
    'a different source tab gets its own window');
  // Back on the first tab, its original window is focused again without a new one.
  await popup.evaluate(() => localStorage.setItem('amdf:test:activeTab', '1'));
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#pop-out').hidden);
  await popup.evaluate(() => localStorage.removeItem('amdf:test:updatedWindow'));
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:test:updatedWindow'));
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:test:createCount')), '2',
    'returning to the first tab must not create a window');
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedWindow'))),
    { id: createdId, info: { focused: true } });
  // A window that closes between enumeration and focus is replaced by a fresh one.
  await popup.evaluate(id => {
    chrome.windows.update = async target => {
      if (target === id) throw new Error(`No window with id: ${id}`);
      window.__updatedWindow = { id: target, info: { focused: true } };
    };
  }, createdId);
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => window.__createCount === 3);
  const replacedId = await popup.evaluate(() => window.__createdWindowId);
  // A closed window is no longer enumerated, so the next click opens a fresh one too.
  await popup.evaluate(ids => {
    const windows = JSON.parse(localStorage.getItem('amdf:test:windows') || '{}');
    for (const id of ids) delete windows[id];
    localStorage.setItem('amdf:test:windows', JSON.stringify(windows));
  }, [createdId, replacedId]);
  await popup.locator('#pop-out').click();
  await popup.waitForFunction(() => window.__createCount === 4);
  assert.match(await popup.evaluate(() => window.__createdWindow.url), /popup\.html\?tab=1$/,
    'a closed window is replaced by a new one for the same tab');
  await popup.goto(created.url);
  await popup.waitForFunction(() => document.querySelector('#playlist-name').textContent.includes('My playlist'));
  assert.equal(await popup.locator('#pop-out').isVisible(), false);
  assert.equal(await popup.evaluate(() => document.documentElement.dataset.window), 'pop-out');
  assert.equal(await popup.locator('#scan').textContent(), 'Scan for duplicates');
  assert.equal(await popup.locator('#focus-playlist').isVisible(), true);
  await popup.evaluate(() => {
    localStorage.removeItem('amdf:test:updatedTab');
    localStorage.removeItem('amdf:test:updatedWindow');
  });
  await popup.locator('#focus-playlist').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:test:updatedTab') && localStorage.getItem('amdf:test:updatedWindow'));
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedTab'))), { id: 1, info: { active: true } });
  assert.deepEqual(await popup.evaluate(() => JSON.parse(localStorage.getItem('amdf:test:updatedWindow'))), { id: 1, info: { focused: true } });
  console.log('PASS: pop-out opens the popup in its own window pinned to the originating tab');

  // A resized or zoomed pop-out has a real narrow viewport. It must reflow, not scroll sideways.
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled && document.querySelector('#duplicate-list li'));
  for (const width of [1920, 820, 400, 300, 240]) {
    await popup.setViewportSize({ width, height: 700 });
    const fit = await popup.evaluate(() => ({ body: document.body.getBoundingClientRect().width,
      client: document.scrollingElement.clientWidth, scroll: document.scrollingElement.scrollWidth }));
    if (fit.scroll > fit.client) {
      console.log('overflow diagnostics', width, await popup.evaluate(() => [...document.querySelectorAll('body *')]
        .filter(el => el.getBoundingClientRect().right > document.scrollingElement.clientWidth + 1)
        .slice(0, 12).map(el => ({ id: el.id, cls: el.className, tag: el.tagName, right: el.getBoundingClientRect().right, width: el.getBoundingClientRect().width }))));
    }
    assert.ok(fit.scroll <= fit.client, `pop-out at ${width}px must not scroll horizontally`);
    assert.ok(fit.body <= Math.min(1120, width), `pop-out at ${width}px respects the desktop reading width`);
    assert.ok(fit.body >= Math.min(1120, width - 20), `pop-out body at ${width}px uses the window width`);
    await captureEvidence(popup, `ui-popout-${width}.png`);
  }
  await popup.setViewportSize({ width: 380, height: 640 });
  console.log('PASS: pop-out reflows down to 240px without horizontal scroll');

  // An idle pop-out outlives page changes, which would have closed a toolbar popup. It follows
  // its tab through tabs.onUpdated (no extra permission): the same playlist changes nothing,
  // anything else is reported at once.
  const tabEvent = (change, tabId = 1) => popup.evaluate(
    ({ change, tabId }) => window.__tabUpdated.forEach(listener => listener(tabId, change)), { change, tabId });
  await tabEvent({ status: 'complete' });
  await popup.waitForTimeout(150);
  assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
  assert.equal(await popup.locator('#duplicate-list li').count(), 1);
  await apple.evaluate(() => history.replaceState({}, '', '/us/browse'));
  await tabEvent({ title: 'Browse' });
  await tabEvent({ status: 'complete' }, 2);
  await popup.waitForTimeout(150);
  assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete', 'title changes and other tabs are ignored');
  await tabEvent({ status: 'complete' });
  await popup.getByRole('heading', { name: 'Open a playlist', exact: true }).waitFor();
  assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
  assert.equal(await popup.locator('#scan').isVisible(), false);
  assert.equal(await popup.locator('#duplicate-list li').count(), 0);
  assert.equal(await popup.locator('#playlist-name').textContent(), 'No playlist open');
  await tabEvent({ status: 'complete' });
  await popup.waitForTimeout(150);
  assert.equal(await popup.locator('#status-title').textContent(), 'Open a playlist', 'an unchanged non-playlist page is not reconnected');
  await apple.evaluate(() => history.replaceState({}, '', '/us/library/playlist/p.other'));
  await tabEvent({ url: 'https://music.apple.com/us/library/playlist/p.other' });
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  assert.equal(await popup.locator('#scan').textContent(), 'Scan for duplicates');
  assert.equal(await popup.locator('#duplicate-list li').count(), 0);
  await apple.evaluate(() => history.replaceState({}, '', '/us/library/playlist/p.fixture'));
  console.log('PASS: an idle pop-out notices when its tab leaves the playlist and recovers when it returns');


  // The checks below run in a pop-out pinned to tab 1, so they follow tabs.onUpdated and onRemoved.
  const openPinned = async (scenario, { delay = 25, path = '/us/library/playlist/p.fixture' } = {}) => {
    await apple.evaluate(({ scenario, delay, path }) => {
      window.scenario = scenario;
      window.requests = [];
      window.fixtureDelay = delay;
      history.replaceState({}, '', path);
    }, { scenario, delay, path });
    await popup.goto(popupUrl + '?reset=1&tab=1');
  };
  const scanText = () => popup.locator('#scan').evaluate(el => el.hidden ? '(hidden)' : el.textContent);
  const settled = () => popup.waitForFunction(() => {
    const button = document.querySelector('#scan');
    return button.hidden || !button.disabled;
  });

  // A playlist over the limit offers no scan, so a pop-out must notice the user trimming it.
  await openPinned('huge');
  await popup.getByRole('heading', { name: 'Playlist too large to scan', exact: true }).waitFor();
  assert.equal(await scanText(), '(hidden)');
  await apple.evaluate(() => { window.scenario = 'duplicates'; });
  await tabEvent({ status: 'complete' });
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  assert.equal(await scanText(), 'Scan for duplicates');
  await openPinned('duplicates');
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.locator('#scan').click();
  await settled();
  assert.equal(await scanText(), 'Scan again');
  await apple.evaluate(() => { window.scenario = 'huge'; });
  await popup.locator('#scan').click();
  await settled();
  assert.equal(await popup.locator('#status').getAttribute('data-code'), 'LIMIT');
  assert.equal(await scanText(), '(hidden)', 'a limit hit mid-scan offers no scan');
  assert.equal(await popup.locator('#duplicate-list li').count(), 1, 'the last scan stays visible');
  await apple.evaluate(() => { window.scenario = 'duplicates'; });
  await tabEvent({ url: 'https://music.apple.com/us/library/playlist/p.fixture' });
  await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scan again' && !document.querySelector('#scan').hidden);
  assert.equal(await popup.locator('#status-title').textContent(), 'Showing last scan');
  console.log('PASS: a pop-out offers a scan again once an over-limit playlist is trimmed, at connect and mid-scan');

  // Events that arrive while connecting or scanning are replayed once the work finishes.
  await openPinned('duplicates', { delay: 600 });
  await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Connecting to Apple Music…');
  await apple.evaluate(() => history.pushState({}, '', '/us/library/playlist/p.other'));
  await tabEvent({ url: 'https://music.apple.com/us/library/playlist/p.other' });
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.waitForTimeout(800);
  assert.ok((await apple.evaluate(() => window.requests)).some(path => path.includes('p.other')),
    'the pop-out reconnected to the playlist its tab moved to while it was connecting');
  assert.equal(await scanText(), 'Scan for duplicates');
  await openPinned('many', { delay: 150 });
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => document.querySelector('#scan').textContent === 'Scanning…');
  await apple.evaluate(() => history.pushState({}, '', '/us/browse'));
  await tabEvent({ status: 'complete' });
  await popup.getByRole('heading', { name: 'Open a playlist', exact: true }).waitFor();
  assert.equal(await scanText(), '(hidden)', 'a navigation during a scan is followed once the scan ends');
  console.log('PASS: a pop-out follows its tab even when the move happens during a connect or a scan');

  // The old pop-out explains how to resume from a new Apple Music tab.
  await openPinned('duplicates');
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.evaluate(() => {
    chrome.tabs.get = async () => { throw new Error('No tab with id: 1'); };
    window.__tabRemoved.forEach(listener => listener(1));
  });
  await popup.getByRole('heading', { name: 'Apple Music tab closed', exact: true }).waitFor();
  assert.equal(await popup.locator('#status-detail').textContent(),
    'Choose a playlist in Apple Music, then open Duplicate Finder from that tab.');
  assert.equal(await popup.locator('#status').getAttribute('data-error'), 'false');
  assert.doesNotMatch(await popup.locator('#status').innerText(), /Error code/);
  assert.equal(await popup.locator('#playlist').isHidden(), true);
  const recoveryLink = popup.getByRole('link', { name: 'Open Apple Music (new tab)', exact: true });
  assert.equal(await recoveryLink.isVisible(), true);
  assert.equal(await recoveryLink.getAttribute('href'), 'https://music.apple.com/');
  assert.equal(await recoveryLink.getAttribute('target'), '_blank');
  const [reopenedMusic] = await Promise.all([context.waitForEvent('page'), recoveryLink.click()]);
  await reopenedMusic.waitForURL('https://music.apple.com/');
  await reopenedMusic.close();
  assert.equal(await scanText(), '(hidden)');
  assert.equal(await popup.getByRole('button', { name: /Retry|Scan/ }).count(), 0);
  await assertAccessible(popup, 'closed-tab state');
  await captureEvidence(popup, 'ui-tab-closed.png');
  console.log('PASS: a pop-out whose Apple Music tab was closed offers Apple Music in a new tab');

  // Clear results ends the failed rescan it sat beside, so the button goes back to a first scan.
  await openPinned('duplicates');
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.locator('#scan').click();
  await settled();
  await recordStatus(popup);
  await apple.evaluate(() => { window.scenario = 'rate'; });
  await popup.locator('#scan').click();
  await settled();
  assert.equal(await scanText(), 'Retry scan');
  const announcedFailure = (await popup.evaluate(() => window.__announced)).filter(text => /^Scan failed/.test(text));
  assert.ok(announcedFailure.length > 0, 'the failure is announced');
  for (const text of announcedFailure) assert.doesNotMatch(text, /\.\./, 'an announcement has no doubled period');
  assert.match(announcedFailure.at(-1), /Retry scan\.\nShowing your last scan.*extra copies\.$/s);
  await openSettings();
  await popup.getByRole('button', { name: 'Clear saved results' }).click();
  await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
  assert.equal(await scanText(), 'Scan for duplicates');
  console.log('PASS: Clear results resets a failed rescan, and announcements have no doubled period');

  // The sticky controls grow as they wrap, so a focused row must clear their live height, not a fixed offset.
  await openPinned('many', { delay: 5 });
  await popup.getByRole('heading', { name: 'Ready to scan this playlist', exact: true }).waitFor();
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => document.querySelectorAll('#duplicate-list li').length > 0);
  await settled();
  await openOptions();
  const underBar = () => popup.evaluate(() => {
    const bar = document.querySelector('#results-controls').getBoundingClientRect().bottom;
    const focused = document.activeElement;
    const inList = !!focused?.closest('#duplicate-list');
    return { inList, covered: inList && focused.getBoundingClientRect().top < bar - 0.5,
      name: focused?.className || focused?.tagName, top: Math.round(focused?.getBoundingClientRect().top), bar: Math.round(bar) };
  });
  await popup.setViewportSize({ width: 380, height: 600 });
  await popup.evaluate(() => document.querySelector('#show-more').scrollIntoView({ block: 'end' }));
  await popup.locator('#show-more').focus();
  let checked = 0;
  for (let press = 0; press < 40; press++) {
    await popup.keyboard.press('Shift+Tab');
    const state = await underBar();
    if (!state.inList) continue;
    checked++;
    assert.equal(state.covered, false, `Shift+Tab focus on ${state.name} sits under the sticky bar (top ${state.top}, bar ${state.bar})`);
  }
  assert.ok(checked >= 20, 'Shift+Tab walked through the list rows');
  for (const width of [380, 300, 240]) {
    await resizePopup(popup, { width, height: 600 });
    await popup.evaluate(() => window.scrollTo(0, 0));
    await popup.locator('#show-more').click();
    const state = await underBar();
    assert.equal(state.inList, true, 'Show more moves focus to the first new row');
    assert.equal(state.covered, false, `Show more at ${width}px puts the first new row under the sticky bar (top ${state.top}, bar ${state.bar})`);
    if (width === 240) {
      assert.equal(await popup.evaluate(() => document.querySelector('#results-controls').contains(document.querySelector('#results-options'))), true,
        'filter controls overlay the sheet instead of enlarging the sticky bar');
      assert.ok(state.bar < 170, `the compact sticky bar stays under 170px in the narrowest pop-out (actual ${state.bar})`);
    }
  }
  await resizePopup(popup, { width: 380, height: 640 });
  console.log('PASS: focused rows clear the sticky controls at 380px, 300px and 240px');

  // Rescan comparison: a passive note beside the list, never a separate view or a to-do.
  await apple.evaluate(() => {
    window.scenario = 'duplicates'; window.fixtureDelay = 25;
    history.replaceState({}, '', '/us/library/playlist/p.fixture');
  });
  await popup.goto(popupUrl + '?reset=1');
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  const scanScenario = async scenario => {
    await apple.evaluate(value => { window.scenario = value; }, scenario);
    await popup.locator('#scan').click();
    await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  };
  await scanScenario('duplicates');
  assert.equal(await popup.locator('#scan-comparison').isVisible(), false);
  assert.equal(await popup.locator('#results').isVisible(), true);
  await captureEvidence(popup, 'redesigned-results.png', { fullPage: true });
  // A cancelled rescan leaves the results and focus in place.
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.fixtureDelay = 600; });
  await popup.locator('#scan').click();
  await popup.locator('#cancel').click();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#results').isVisible(), true);
  assert.equal(await popup.evaluate(() => document.activeElement.id), 'scan');
  await apple.evaluate(() => { window.scenario = 'malformed'; window.fixtureDelay = 25; });
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#status-title').textContent(), 'Scan failed');
  assert.equal(await popup.locator('#scan-comparison').isVisible(), false);
  await scanScenario('partial');
  assert.match(await popup.locator('#comparison-summary').textContent(), /Extra copies fell from 2 to 1/);
  assert.equal(await popup.locator('#comparison-title').textContent(), 'Since your last scan');
  assert.equal(await popup.locator('#results').isVisible(), true, 'the list stays on screen next to the comparison');
  assert.equal(await popup.locator('#summary-title').textContent(), '1 repeated song');
  await captureEvidence(popup, 'redesigned-comparison.png', { fullPage: true });
  await scanScenario('distinct');
  assert.equal(await popup.locator('#scan-comparison').isVisible(), true);
  assert.match(await popup.locator('#comparison-summary').textContent(), /Extra copies fell from 1 to 0/);
  assert.equal(await popup.locator('#summary-title').textContent(), 'No repeated songs');
  await assertAccessible(popup, 'rescan comparison');
  await popup.locator('#resolved-summary').click();
  await popup.waitForFunction(() => document.querySelector('#resolved-songs').textContent === 'Numb — Linkin Park');
  await scanScenario('duplicates');
  assert.match(await popup.locator('#comparison-summary').textContent(), /Extra copies rose from 0 to 2/);
  assert.equal(await popup.locator('.new-repeat').textContent(), 'New');
  await scanScenario('coverage');
  assert.equal(await popup.locator('#coverage-note').isVisible(), true);
  assert.match(await popup.locator('#coverage-note').textContent(), /some repeats may be missing/);
  assert.match(await popup.locator('#comparison-summary').textContent(), /changes cannot be confirmed/);
  assert.equal(await popup.locator('.new-repeat').count(), 0);
  await scanScenario('distinct');
  assert.match(await popup.locator('#comparison-summary').textContent(), /changes cannot be confirmed/);
  await scanScenario('empty');
  await openSettings();
  assert.equal(await popup.locator('#clear-results').isVisible(), true);
  await openSettings();
  await popup.locator('#clear-results').click();
  await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
  assert.equal(await popup.locator('#scan-comparison').isVisible(), false);
  await scanScenario('fiftyOne');
  await openSettings();
  await popup.locator('#clear-results').click();
  await popup.getByRole('heading', { name: 'Results cleared', exact: true }).waitFor();
  await scanScenario('fiftyOne');
  for (const width of [380, 300, 240]) {
    await resizePopup(popup, { width, height: 640 });
    assert.equal(await popup.evaluate(() => document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth), true);
  }
  await resizePopup(popup, { width: 380, height: 640 });
  console.log('PASS: read-only results with an inline rescan comparison, failed and cancelled rescans, new duplicates and incomplete-identification comparison');

  // A default scan hands off to a pinned window. The handoff is consumed once.
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; });
  await popup.evaluate(() => localStorage.clear());
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#scan-window').isChecked(), true);
  assert.equal(await popup.locator('#status-detail').textContent(), 'Finds exact copies of the same song and where each copy appears. Scanning never changes your library. Scanning opens in a separate window.');
  await openSettings();
  await popup.locator('#scan-window').uncheck();
  assert.equal(await popup.locator('#status-detail').textContent(), 'Finds exact copies of the same song and where each copy appears. Scanning never changes your library. Keep this popup open while scanning.');
  await popup.locator('#scan-window').check();
  assert.equal(await popup.locator('#status-detail').textContent(), 'Finds exact copies of the same song and where each copy appears. Scanning never changes your library. Scanning opens in a separate window.');
  await popup.locator('#settings > summary').click();
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => window.__createdWindow);
  const handedOff = await popup.evaluate(() => window.__createdWindow);
  assert.match(handedOff.url, /[?&]tab=1/);
  assert.equal(new URL(handedOff.url).searchParams.get('scan'), 'p.fixture');
  assert.equal(await apple.evaluate(() => window.requests.some(path => path.includes('/tracks?'))), false);
  await popup.goto(handedOff.url);
  await popup.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan complete');
  assert.equal(await popup.locator('#scan-window-option').isVisible(), false);
  assert.equal(new URL(popup.url()).searchParams.has('scan'), false);
  const trackRequests = await apple.evaluate(() => window.requests.filter(path => path.includes('/tracks?')).length);
  await popup.reload();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await apple.evaluate(() => window.requests.filter(path => path.includes('/tracks?')).length), trackRequests);
  await popup.goto(popupUrl + '?tab=1&scan=p.other');
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await apple.evaluate(() => window.requests.filter(path => path.includes('/tracks?')).length), trackRequests);
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  // With no scan window open for the tab, a creation failure must be visible.
  await popup.evaluate(() => {
    localStorage.setItem('amdf:test:windows', '{}');
    chrome.windows.create = async () => { throw new Error('Cannot open window'); };
  });
  await popup.locator('#scan').click();
  await popup.getByRole('heading', { name: 'Could not open a scan window', exact: true }).waitFor();
  assert.equal(await popup.locator('#scan').isEnabled(), true);
  await openSettings();
  await popup.locator('#scan-window').uncheck();
  await popup.reload();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  assert.equal(await popup.locator('#scan-window').isChecked(), false);
  await scanScenario('duplicates');
  assert.equal(await popup.locator('#status-title').textContent(), 'Scan complete');
  console.log('PASS: default window handoff, one-shot autostart, playlist guard, visible window failure and remembered inline choice');

  // Pressing Scan while a pop-out for the tab is already open must not duplicate the
  // window: the existing one is focused and the scan is handed to it through storage.
  await apple.evaluate(() => {
    window.scenario = 'duplicates';
    window.requests = [];
    window.fixtureDelay = 25;
    history.replaceState({}, '', '/us/library/playlist/p.fixture');
  });
  await popup.evaluate(() => localStorage.clear());
  const scanWin = await spawnPopupPage();
  await scanWin.goto(popupUrl + '?tab=1');
  await scanWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
  await popup.evaluate(url => {
    localStorage.setItem('amdf:test:windows', JSON.stringify({ 55: url }));
  }, scanWin.url());
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  const createsBefore = await popup.evaluate(() => Number(localStorage.getItem('amdf:test:createCount')) || 0);
  await popup.evaluate(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'amdf:scan-request:v1:1') throw new DOMException('Storage full', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
  });
  await popup.locator('#scan').click();
  await popup.getByRole('heading', { name: 'Could not send the scan to the open window', exact: true }).waitFor();
  assert.equal(await scanWin.locator('#status-title').textContent(), 'Ready to scan this playlist');
  await popup.reload();
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.locator('#scan').click();
  // The scan runs to completion in the existing window without a click there.
  await scanWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan complete');
  // The cache write is still in flight when the completion renders; wait for it
  // so nothing can re-write storage after a later clear.
  await scanWin.waitForFunction(() => localStorage.getItem('amdf:last-scan:v1') !== null);
  assert.equal(await popup.evaluate(() => Number(localStorage.getItem('amdf:test:createCount')) || 0), createsBefore,
    'no second scan window may be created');
  const focusedWindow = JSON.parse(await popup.evaluate(() => localStorage.getItem('amdf:test:updatedWindow') || 'null'));
  assert.equal(focusedWindow?.id, 55);
  assert.equal(focusedWindow?.info?.focused, true);
  // The handed-off scan request is single-use.
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:scan-request:v1:1')), null);
  console.log('PASS: scan handoff focuses an open pop-out instead of duplicating it, and the scan runs there once');

  // A handoff that reaches a pop-out while it is still connecting is not dropped:
  // once the playlist is ready, the scan the user asked for starts there.
  await apple.evaluate(() => {
    window.scenario = 'duplicates';
    window.requests = [];
    window.metadataGate = new Promise(resolve => { window.releaseMetadata = resolve; });
    history.replaceState({}, '', '/us/library/playlist/p.fixture');
  });
  await scanWin.goto(popupUrl + '?tab=1');
  await apple.waitForFunction(() => window.requests.some(path => !path.includes('/tracks?')));
  assert.equal(await scanWin.locator('#scan').isDisabled(), true);
  await popup.evaluate(url => {
    localStorage.setItem('amdf:test:windows', JSON.stringify({ 55: url }));
  }, scanWin.url());
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:scan-request:v1:1') !== null);
  await apple.evaluate(() => {
    window.releaseMetadata();
    delete window.releaseMetadata;
    delete window.metadataGate;
  });
  await scanWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan complete');
  // As in the first handoff, the cache write is still in flight when completion renders.
  await scanWin.waitForFunction(() => localStorage.getItem('amdf:last-scan:v1') !== null);
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:scan-request:v1:1')), null,
    'the delayed handoff is consumed once it starts');
  console.log('PASS: scan handoff waits for a connecting pop-out and starts once it is ready');

  // An over-limit pop-out re-checks its tab when it regains focus, so trimming the
  // playlist in place (no navigation, no tab events) re-enables scanning.
  await apple.evaluate(() => { window.scenario = 'huge'; window.requests = []; });
  // A cached scan would keep the failure beside valid results; the dead end only
  // exists with nothing on screen.
  await scanWin.evaluate(() => localStorage.clear());
  await scanWin.goto(popupUrl + '?tab=1');
  await scanWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Playlist too large to scan');
  assert.equal(await scanWin.locator('#scan').isVisible(), false);
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; });
  await scanWin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await scanWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
  assert.equal(await scanWin.locator('#scan').isVisible(), true);
  assert.ok(await apple.evaluate(() => window.requests.length > 0), 'focus must re-check the playlist');
  // Focusing again without a change must not reinitialize.
  const requestsBeforeFocus = await apple.evaluate(() => window.requests.length);
  await scanWin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await scanWin.waitForTimeout(500);
  assert.equal(await apple.evaluate(() => window.requests.length), requestsBeforeFocus,
    'an unchanged playlist must not be refetched on focus');
  await scanWin.close();
  console.log('PASS: a pop-out re-checks its tab on focus, recovering from an in-place trim without refetching when unchanged');

  const openFreshPinned = async ({ scenario = 'duplicates', delay = 25, path = '/us/library/playlist/p.fixture', query = '?tab=1' } = {}) => {
    await apple.evaluate(({ scenario, delay, path }) => {
      window.scenario = scenario;
      window.requests = [];
      window.fixtureDelay = delay;
      history.replaceState({}, '', path);
    }, { scenario, delay, path });
    const page = await spawnPopupPage();
    await page.goto(popupUrl + query);
    await page.waitForFunction(() => {
      const button = document.querySelector('#scan');
      return button.hidden || !button.disabled;
    });
    return page;
  };
  const waitScanComplete = page => page.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan complete');
  const clickScanAndComplete = async page => {
    await page.locator('#scan').click();
    await waitScanComplete(page);
    await page.waitForFunction(() => !document.querySelector('#scan').disabled);
  };

  const refocus = page => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const changedNotice = page => page.waitForFunction(() => document.querySelector('#status').dataset.cacheFreshness === 'changed', null, { timeout: 5_000 });
  await popup.evaluate(() => localStorage.clear());
  const editedWin = await openFreshPinned();
  await clickScanAndComplete(editedWin);
  await apple.evaluate(() => { window.requests = []; });
  await refocus(editedWin);
  await apple.waitForFunction(() => window.requests.length > 0, null, { timeout: 5_000 });
  await editedWin.waitForTimeout(300);
  assert.equal(await editedWin.locator('#status').isHidden(), true, 'an unchanged playlist stays quiet on focus');
  await apple.evaluate(() => { window.scenario = 'unavailable'; });
  await refocus(editedWin);
  await editedWin.waitForTimeout(2_600);
  assert.equal(await editedWin.locator('#status').isHidden(), true, 'a failed background check leaves the results alone');
  assert.equal(await editedWin.locator('#scan').textContent(), 'Scan again');
  await apple.evaluate(() => { window.scenario = 'edited'; });
  await refocus(editedWin);
  await changedNotice(editedWin);
  assert.equal(await editedWin.locator('#status').isVisible(), true);
  assert.match(await editedWin.locator('#status-detail').textContent(), /The playlist changed since this scan\. Scan again to refresh\./);
  assert.equal(await editedWin.locator('#duplicate-list > li').count(), 1, 'the last scan stays on screen');
  await clickScanAndComplete(editedWin);
  assert.equal(await editedWin.locator('#status').isHidden(), true, 'a new scan clears the warning');
  await editedWin.close();

  await popup.evaluate(() => localStorage.clear());
  await apple.evaluate(() => { window.noTrackCount = true; });
  const removedWin = await openFreshPinned({ scenario: 'noMarker' });
  await clickScanAndComplete(removedWin);
  await apple.evaluate(() => { window.removedSongs = 1; });
  await refocus(removedWin);
  await changedNotice(removedWin);
  await removedWin.close();

  await popup.evaluate(() => localStorage.clear());
  await apple.evaluate(() => { window.noTrackCount = false; window.removedSongs = 0; });
  const scrolledWin = await openFreshPinned({ scenario: 'many' });
  await clickScanAndComplete(scrolledWin);
  await scrolledWin.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await apple.evaluate(() => { window.removedSongs = 1; });
  await refocus(scrolledWin);
  await changedNotice(scrolledWin);
  await scrolledWin.locator('#results-feedback').waitFor({ state: 'visible', timeout: 5_000 });
  assert.equal(await scrolledWin.locator('#results-feedback-text').textContent(), 'The playlist changed since this scan. Scan again to refresh.');
  await scrolledWin.close();
  await apple.evaluate(() => { window.removedSongs = 0; });
  console.log('PASS: a pop-out warns on focus when its scanned playlist was edited, and stays quiet otherwise');

  // Catalog playlist ids may contain underscores.
  await popup.evaluate(() => localStorage.clear());
  const underscoreWin = await openFreshPinned({ path: '/us/playlist/fixture/pl.u-ABC_1' });
  await clickScanAndComplete(underscoreWin);
  assert.ok(await apple.evaluate(() => window.requests.some(request =>
    request === '/v1/catalog/us/playlists/pl.u-ABC_1' || request.startsWith('/v1/catalog/us/playlists/pl.u-ABC_1/'))),
    'the underscore playlist id must reach the catalog API unchanged');
  await underscoreWin.close();
  console.log('PASS: catalog playlist ids with underscores scan end to end');

  // Theme changes are live across open popup windows through the storage event.
  const themeA = await spawnPopupPage();
  await themeA.goto(popupUrl);
  await themeA.waitForFunction(() => !document.querySelector('#scan').disabled);
  const themeB = await spawnPopupPage();
  await themeB.goto(popupUrl);
  await themeB.waitForFunction(() => !document.querySelector('#scan').disabled);
  await themeA.evaluate(() => { document.querySelector('#settings').open = true; });
  await themeA.locator('#theme-choice').selectOption('light');
  await themeB.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await themeA.evaluate(() => { document.querySelector('#settings').open = true; });
  await themeA.locator('#theme-choice').selectOption('dark');
  await themeB.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(await themeA.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await themeA.evaluate(() => { document.querySelector('#settings').open = true; });
  await themeA.locator('#scan-window').click();
  await themeB.waitForFunction(() => document.querySelector('#scan-window').checked === false);
  await themeA.close();
  await themeB.close();
  console.log('PASS: theme changes synchronize live across open windows');

  // A pop-out in a retryable scan-failure state is a valid handoff target.
  await popup.evaluate(() => localStorage.clear());
  const retryWin = await openFreshPinned();
  await apple.evaluate(() => { window.scenario = 'malformed'; window.requests = []; });
  await retryWin.locator('#scan').click();
  await retryWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan failed');
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; });
  await popup.evaluate(url => {
    localStorage.setItem('amdf:test:windows', JSON.stringify({ 55: url }));
    localStorage.removeItem('amdf:scan-window:v1');
  }, retryWin.url());
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.locator('#scan').click();
  await waitScanComplete(retryWin);
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:scan-request:v1:1')), null);
  await retryWin.close();
  console.log('PASS: scan handoff starts from a retryable scan-failure state');

  // A mismatched request must survive the old playlist's scan and start after reconnecting.
  const movingWin = await openFreshPinned({ delay: 25 });
  await apple.evaluate(() => { window.fixtureDelay = 2_000; });
  await movingWin.locator('#scan').click();
  await movingWin.waitForFunction(() => document.querySelector('#cancel').hidden === false);
  await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')), null, { polling: 50 });
  await apple.evaluate(() => {
    window.fixtureDelay = 25;
    window.requests = [];
    history.replaceState({}, '', '/us/library/playlist/p.other');
  });
  await popup.evaluate(url => {
    localStorage.setItem('amdf:test:windows', JSON.stringify({ 55: url }));
  }, movingWin.url());
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => localStorage.getItem('amdf:scan-request:v1:1') !== null);
  await movingWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Scan complete', null, { timeout: 15_000 });
  assert.equal(await popup.evaluate(() => localStorage.getItem('amdf:scan-request:v1:1')), null);
  assert.ok(await apple.evaluate(() => window.requests.some(request => request.startsWith('/v1/me/library/playlists/p.other/'))),
    'the surviving request must scan the new playlist after reconnecting');
  await movingWin.close();
  console.log('PASS: scan handoff survives an active scan of a different playlist');

  // A storefront in a scan handoff must match the connected catalog playlist.
  const mismatchStartup = await openFreshPinned({
    path: '/us/playlist/fixture/pl.fixture',
    query: '?tab=1&scan=pl.fixture&storefront=gb',
  });
  await mismatchStartup.waitForTimeout(300);
  assert.equal(await mismatchStartup.locator('#status-title').textContent(), 'Ready to scan this playlist');
  assert.equal(await apple.evaluate(() => window.requests.filter(request => request.includes('/tracks')).length), 0,
    'a mismatched startup storefront must not scan');
  await mismatchStartup.close();
  const mismatchWin = await openFreshPinned({ path: '/us/playlist/fixture/pl.fixture' });
  const catalogCallsBefore = await apple.evaluate(() => window.requests.filter(request => request.includes('/tracks')).length);
  await popup.evaluate(() => {
    localStorage.setItem('amdf:scan-request:v1:1', JSON.stringify({ tab: 1, at: Date.now(), playlist: 'pl.fixture', storefront: 'gb' }));
  });
  await mismatchWin.waitForTimeout(700);
  assert.equal(await mismatchWin.locator('#status-title').textContent(), 'Ready to scan this playlist');
  assert.equal(await apple.evaluate(() => window.requests.filter(request => request.includes('/tracks')).length), catalogCallsBefore,
    'a mismatched stored storefront must not scan');
  await mismatchWin.close();
  console.log('PASS: storefront mismatches reject startup and storage scan handoffs');

  // A rescan keeps live progress outside the collapsible session log and announces the comparison.
  await popup.evaluate(() => localStorage.clear());
  const detailWin = await openFreshPinned();
  await clickScanAndComplete(detailWin);
  assert.equal(await detailWin.locator('#scan-details').evaluate(details => details.open), false,
    'completed results collapse the scan disclosure');
  await apple.evaluate(() => { window.scenario = 'partial'; window.requests = []; window.fixtureDelay = 600; });
  await recordStatus(detailWin);
  await detailWin.locator('#scan').click();
  await detailWin.waitForFunction(() => document.querySelector('#status-detail').textContent.includes('Previous results stay visible'));
  assert.equal(await detailWin.locator('#scan-details').evaluate(details => details.open), false,
    'a rescan does not move live progress into the collapsible session log');
  assert.equal(await detailWin.locator('#status-detail').isVisible(), true);
  await apple.evaluate(() => { window.fixtureDelay = 25; });
  await waitScanComplete(detailWin);
  const comparisonAnnouncements = await detailWin.evaluate(() => window.__announced);
  assert.ok(comparisonAnnouncements.some(text => text.includes('Since your last scan.') && /Extra copies fell/.test(text)),
    `comparison announcement missing: ${comparisonAnnouncements.join(' | ')}`);
  await detailWin.close();
  console.log('PASS: rescan keeps live progress visible and announces the comparison to screen readers');

  // Clearing a cache in another window while this one connects must remove the restored copy.
  await popup.evaluate(() => localStorage.clear());
  const cacheWin = await openFreshPinned();
  await clickScanAndComplete(cacheWin);
  await apple.evaluate(() => { window.fixtureDelay = 2_000; });
  await cacheWin.goto(popupUrl + '?tab=1');
  await cacheWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
  await popup.evaluate(() => localStorage.removeItem('amdf:last-scan:v1'));
  await cacheWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist', null, { timeout: 6_000 });
  assert.equal(await cacheWin.locator('#duplicate-list li').count(), 0);
  await cacheWin.close();
  console.log('PASS: a cache cleared in another window during connect is not shown');

  // A window that was already open uses another window's stored scan as its rescan baseline.
  await popup.evaluate(() => localStorage.clear());
  const baselineA = await openFreshPinned();
  const baselineB = await openFreshPinned();
  await clickScanAndComplete(baselineA);
  await apple.evaluate(() => { window.scenario = 'partial'; window.requests = []; });
  await clickScanAndComplete(baselineB);
  assert.equal(await baselineB.locator('#scan-comparison').isVisible(), true,
    'the second window must compare against the first window\'s stored scan');
  assert.match(await baselineB.locator('#scan-comparison').textContent(), /Extra copies fell/);
  await baselineA.close();
  await baselineB.close();
  console.log('PASS: rescan comparison uses a baseline stored by another window');

  // Uncached results survive a same-playlist reconnect after an over-limit scan is fixed.
  await popup.evaluate(() => localStorage.clear());
  const uncachedWin = await openFreshPinned();
  await uncachedWin.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__restoreStorageSetItem = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === 'amdf:last-scan:v1') throw new DOMException('full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await clickScanAndComplete(uncachedWin);
  await uncachedWin.locator('.song-details summary').click();
  await uncachedWin.evaluate(() => window.__restoreStorageSetItem());
  assert.equal(await uncachedWin.locator('#results-feedback').textContent(), 'These results are too large to keep after closing. Use Copy cleanup list or Download CSV to save them.');
  await apple.evaluate(() => { window.scenario = 'huge'; window.requests = []; });
  await uncachedWin.locator('#scan').click();
  await uncachedWin.waitForFunction(() => document.querySelector('#status').dataset.code === 'LIMIT');
  assert.equal(await uncachedWin.locator('#duplicate-list li').count(), 1,
    'the failed limit scan must not remove the previous results');
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; });
  await uncachedWin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await uncachedWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan');
  assert.equal(await uncachedWin.locator('#duplicate-list li').count(), 1,
    'same-playlist focus recovery must restore uncached results');
  assert.equal(await uncachedWin.locator('.song-details[open] .positions').isVisible(), true,
    'same-playlist focus recovery must keep an expanded row open');
  assert.equal(await uncachedWin.locator('#scan').isVisible(), true);
  await uncachedWin.close();
  console.log('PASS: uncached results survive same-playlist focus recovery after a limit');

  // Closing the Apple Music tab keeps the completed snapshot and its actions usable.
  await popup.evaluate(() => localStorage.clear());
  const closedWin = await openFreshPinned();
  await clickScanAndComplete(closedWin);
  await closedWin.evaluate(() => {
    chrome.tabs.get = () => Promise.reject(new Error('No tab'));
    window.__tabRemoved.forEach(listener => listener(1));
  });
  await closedWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Apple Music tab closed');
  assert.match(await closedWin.locator('#status-detail').textContent(), /Your last scan is still available/);
  assert.equal(await closedWin.locator('#open-apple-music').isVisible(), true);
  assert.equal(await closedWin.locator('#duplicate-list li').count(), 1);
  assert.equal(await closedWin.locator('#scan').isVisible(), false);
  assert.equal(await closedWin.locator('#copy-cleanup').isEnabled(), true);
  assert.notEqual(await closedWin.locator('#playlist-name').textContent(), 'No playlist open');
  await closedWin.close();
  console.log('PASS: closing the Apple Music tab preserves the completed snapshot');

  // Clear waits on the cache lock, disables Scan meanwhile, and cancels the debounced announcer.
  await popup.evaluate(() => localStorage.clear());
  const clearWin = await openFreshPinned();
  await clickScanAndComplete(clearWin);
  await popup.evaluate(() => {
    window.__scanCacheLockHeld = new Promise(resolve => {
      navigator.locks.request('amdf:scan-cache', () => new Promise(release => {
        window.__releaseScanCacheLock = release;
        resolve();
      }));
    });
  });
  await popup.evaluate(() => window.__scanCacheLockHeld);
  await fillSearch(clearWin, 'Numb');
  await clearWin.evaluate(() => { document.querySelector('#settings').open = true; });
  await clearWin.locator('#clear-results').click();
  await clearWin.waitForFunction(() => document.querySelector('#scan').disabled);
  assert.equal(await clearWin.locator('#duplicate-list li').count(), 1,
    'results remain while the clear is waiting for the cache lock');
  await popup.evaluate(() => window.__releaseScanCacheLock());
  await clearWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Results cleared');
  await clearWin.waitForTimeout(650);
  assert.doesNotMatch(await clearWin.locator('#results-announcer').textContent(), /songs match|songs? shown/,
    'clearing must cancel the pending debounced results announcement');
  assert.equal(await clearWin.locator('#scan').isEnabled(), true);
  await clearWin.close();
  console.log('PASS: clear disables scan while locked and cancels pending result announcements');

  // A concurrent focus event while Clear waits on the cache lock must not resurrect uncached results.
  await popup.evaluate(() => localStorage.clear());
  const clearRaceWin = await openFreshPinned();
  await clearRaceWin.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__restoreSetItem = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === 'amdf:last-scan:v1') throw new DOMException('full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await clickScanAndComplete(clearRaceWin);
  await clearRaceWin.evaluate(() => window.__restoreSetItem());
  await apple.evaluate(() => { window.scenario = 'huge'; window.requests = []; });
  await clearRaceWin.locator('#scan').click();
  await clearRaceWin.waitForFunction(() => document.querySelector('#status').dataset.code === 'LIMIT');
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; });
  await popup.evaluate(() => {
    window.__clearRaceLock = new Promise(resolve => {
      navigator.locks.request('amdf:scan-cache', () => new Promise(release => {
        window.__releaseClearRaceLock = release;
        resolve();
      }));
    });
  });
  await popup.evaluate(() => window.__clearRaceLock);
  await clearRaceWin.evaluate(() => { document.querySelector('#settings').open = true; });
  await clearRaceWin.locator('#clear-results').click();
  await clearRaceWin.waitForFunction(() => document.querySelector('#scan').disabled);
  await clearRaceWin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await clearRaceWin.waitForTimeout(150);
  await popup.evaluate(() => window.__releaseClearRaceLock());
  await clearRaceWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Ready to scan this playlist');
  assert.equal(await clearRaceWin.locator('#duplicate-list li').count(), 0,
    'focus recovery during Clear must not resurrect cleared uncached results');
  await clearRaceWin.close();

  // Focus during a scan must not cause a matching handoff to scan the same playlist twice,
  // and a regionless catalog handoff must pin its resolved storefront.
  await popup.evaluate(() => localStorage.clear());
  const focusScanWin = await openFreshPinned({ delay: 25 });
  await apple.evaluate(() => { window.fixtureDelay = 600; window.requests = []; });
  await focusScanWin.locator('#scan').click();
  await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')), null, { polling: 50 });
  await focusScanWin.evaluate(() => window.dispatchEvent(new Event('focus')));
  await popup.evaluate(() => {
    localStorage.setItem('amdf:scan-request:v1:1', JSON.stringify({ tab: 1, at: Date.now(), playlist: 'p.fixture' }));
  });
  await apple.evaluate(() => { window.fixtureDelay = 25; });
  await waitScanComplete(focusScanWin);
  await focusScanWin.waitForTimeout(400);
  assert.equal(await apple.evaluate(() => window.requests.filter(path => path.includes('/tracks?')).length), 3,
    'focus during a scan must not let a matching handoff run a second identical scan');
  await focusScanWin.close();

  await apple.evaluate(() => {
    window.scenario = 'duplicates'; window.storefrontId = 'us'; window.requests = []; window.fixtureDelay = 25;
    history.replaceState({}, '', '/playlist/fixture/pl.fixture');
  });
  await popup.evaluate(() => { localStorage.clear(); localStorage.setItem('amdf:test:windows', '{}'); });
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => window.__createdWindow);
  const regionlessHandoffUrl = await popup.evaluate(() => window.__createdWindow.url);
  assert.equal(new URL(regionlessHandoffUrl).searchParams.get('storefront'), 'us',
    'a regionless catalog handoff must carry its resolved storefront');
  await apple.evaluate(() => { delete window.storefrontId; });
  console.log('PASS: clear-vs-focus race, focus-during-scan dedupe, and regionless storefront handoff pinning');

  // Regression checks: plan Clear focus handoff, zero-duration rendering, non-playlist tab close,
  // updated regionless storefront handoff, and progress-tick focus stability on Session log.
  await popup.evaluate(() => localStorage.clear());
  const regWin = await openFreshPinned({ scenario: 'duplicates', delay: 25 });
  await regWin.evaluate(() => {
    const positions = Array.from({ length: 65 }, (_, index) => index + 1);
    positions.push(500);
    const cached = {
      version: 1, playlistId: 'p.fixture', playlistName: 'Zero duration', scannedAt: Date.now(),
      groups: [{
        identity: 'catalog:900', name: 'Zero Track', artist: 'Dr.',
        albumName: 'שלום', durationMs: 0, artworkColor: '#1a2b3c',
        positions, copies: positions.length, extraCopies: positions.length - 1,
      }],
      unidentified: 0, totalTracks: 500, countVerified: true, modificationChecked: true, notes: '',
    };
    localStorage.setItem('amdf:last-scan:v1', JSON.stringify(cached));
  });
  await regWin.goto(popupUrl + '?tab=1');
  await regWin.waitForFunction(() => document.querySelectorAll('#duplicate-list li').length === 1);
  const regressionRow = regWin.locator('#duplicate-list li details');
  assert.equal(await regressionRow.evaluate(el => el.open), false, 'small result sets start collapsed');
  await regressionRow.locator('summary').click();
  assert.match(await regWin.locator('.track-metadata').textContent(), /Duration:0:00/);
  assert.equal(await regWin.locator('.track-metadata [dir="auto"]').textContent(), 'שלום',
    'album metadata must preserve RTL direction with dir=auto');
  assert.match(await regWin.locator('.extras').textContent(), /\+16.*more$/);
  await regWin.getByRole('button', { name: 'Show all 66 positions' }).click();
  assert.match(await regWin.locator('.extras').textContent(), /#500$/);
  await fillSearch(regWin, 'Zero');
  const escapePrevented = await regWin.evaluate(() => {
    const input = document.querySelector('#results-search');
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(escapePrevented, true, 'Escape with a search query must call preventDefault so the toolbar popup stays open');
  assert.equal(await regWin.locator('#results-search').inputValue(), '');

  await apple.evaluate(() => history.pushState({}, '', '/us/browse'));
  await regWin.evaluate(() => { window.__tabUpdated.forEach(listener => listener(1, { status: 'complete' })); });
  await regWin.getByRole('heading', { name: 'Open a playlist', exact: true }).waitFor();
  await apple.evaluate(() => history.pushState({}, '', '/us/library/playlist/p.fixture'));
  await regWin.evaluate(() => { window.__tabUpdated.forEach(listener => listener(1, { status: 'complete' })); });
  await regWin.locator('.song-details[open] .positions').waitFor();

  // Closing a tab after it already navigated off a playlist must update from "Open a playlist" to "Apple Music tab closed".
  await apple.evaluate(() => history.pushState({}, '', '/us/browse'));
  await regWin.evaluate(() => { window.__tabUpdated.forEach(listener => listener(1, { status: 'complete' })); });
  await regWin.getByRole('heading', { name: 'Open a playlist', exact: true }).waitFor();
  await regWin.evaluate(() => {
    chrome.tabs.get = async () => { throw new Error('No tab with id: 1'); };
    window.__tabRemoved.forEach(listener => listener(1));
  });
  await regWin.getByRole('heading', { name: 'Apple Music tab closed', exact: true }).waitFor();
  await regWin.close();

  // Progress ticks must not reparent #scan-details and drop keyboard focus from its summary.
  await popup.evaluate(() => localStorage.clear());
  const progressFocusWin = await openFreshPinned({ scenario: 'duplicates', delay: 400 });
  await progressFocusWin.locator('#scan').click();
  await progressFocusWin.waitForFunction(() => !document.querySelector('#cancel').hidden);
  await progressFocusWin.locator('#settings > summary').click();
  await progressFocusWin.locator('#scan-details > summary').focus();
  await apple.waitForFunction(() => window.requests.filter(path => path.includes('/tracks?')).length >= 2, null, { polling: 50 });
  assert.equal(await progressFocusWin.evaluate(() => document.activeElement === document.querySelector('#scan-details > summary')), true,
    'scan progress ticks must not drop focus from Session log summary');
  await apple.evaluate(() => { window.fixtureDelay = 25; });
  await waitScanComplete(progressFocusWin);
  await progressFocusWin.close();

  // Regionless catalog rescan updates resolvedStorefront so subsequent handoffs pin the new storefront.
  await apple.evaluate(() => {
    window.scenario = 'duplicates'; window.storefrontId = 'us'; window.requests = []; window.fixtureDelay = 25;
    history.replaceState({}, '', '/playlist/fixture/pl.fixture');
  });
  await popup.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('amdf:scan-window:v1', 'false');
    localStorage.setItem('amdf:test:windows', '{}');
  });
  await popup.goto(popupUrl);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await apple.evaluate(() => { window.storefrontId = 'gb'; });
  await popup.locator('#scan').click();
  await waitScanComplete(popup);
  await popup.waitForFunction(() => !document.querySelector('#scan').disabled);
  await popup.evaluate(() => {
    window.__createdWindow = null;
    localStorage.setItem('amdf:scan-window:v1', 'true');
    const option = document.querySelector('#scan-window');
    option.checked = true;
    option.dispatchEvent(new Event('change'));
  });
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => window.__createdWindow);
  assert.equal(new URL(await popup.evaluate(() => window.__createdWindow.url)).searchParams.get('storefront'), 'gb',
    'a regionless catalog handoff after a storefront switch must carry the updated storefront');
  await apple.evaluate(() => { delete window.storefrontId; });
  console.log('PASS: zero-duration display, Clear plan focus, non-playlist tab close, progress focus stability, and updated regionless storefront handoff');

  // UX & interaction invariants: full-width search at 380px, progressive controls,
  // active filter badge & reset, nested Session log stability, multi-version comparison,
  // and a bottom-up cleanup list that remains usable in a narrow dark pop-out.
  await popup.evaluate(() => { localStorage.clear(); localStorage.setItem('amdf:scan-window:v1', 'false'); });
  const uxWin = await openFreshPinned({ scenario: 'many', delay: 25 });
  await uxWin.setViewportSize({ width: 380, height: 640 });
  await clickScanAndComplete(uxWin);
  const geometry = await uxWin.evaluate(() => {
    const search = document.querySelector('#results-search').getBoundingClientRect();
    const row = document.querySelector('#duplicate-list .song-details').getBoundingClientRect();
    return { searchWidth: search.width, rowLeft: row.left, rowWidth: row.width };
  });
  assert.ok(geometry.searchWidth >= 250, `380px search input should stay full width (got ${geometry.searchWidth}px)`);
  assert.ok(geometry.rowWidth >= 330, `rows should use the width formerly consumed by selection controls (got ${geometry.rowWidth}px)`);
  await uxWin.setViewportSize({ width: 820, height: 640 });
  const wideWidth = await uxWin.evaluate(() => document.querySelector('#results').getBoundingClientRect().width);
  assert.ok(wideWidth <= 761, `wide pop-out results keep a readable measure (got ${wideWidth}px)`);
  await uxWin.setViewportSize({ width: 380, height: 640 });

  // Active filter badge, inline Reset, and Escape closing the Filters popover cleanly.
  assert.equal(await uxWin.locator('.search-shortcut').isVisible(), true);
  await uxWin.getByRole('button', { name: 'Filters', exact: true }).click();
  await uxWin.locator('#results-min').selectOption('3');
  assert.equal(await uxWin.locator('#filter-badge').textContent(), '1');
  assert.equal(await uxWin.locator('#results-tools-toggle').getAttribute('data-active'), 'true');
  await uxWin.locator('#results-kind').selectOption('potential');
  assert.equal(await uxWin.locator('#filter-badge').textContent(), '2');
  assert.equal(await uxWin.getByRole('button', { name: 'Filters (2 active)', exact: true }).isVisible(), true);
  await uxWin.locator('#clear-filters').click();
  assert.equal(await uxWin.locator('#filter-badge').isHidden(), true);
  assert.equal(await uxWin.locator('#results-tools-toggle').getAttribute('data-active'), 'false');
  const filterEsc = await uxWin.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return { prevented: event.defaultPrevented, hidden: document.querySelector('#results-options').hidden, activeId: document.activeElement?.id };
  });
  assert.deepEqual(filterEsc, { prevented: true, hidden: true, activeId: 'results-tools-toggle' });

  // Clicking Theme inside Settings must not collapse an open nested Session log.
  await uxWin.locator('#settings > summary').click();
  await uxWin.locator('#scan-details > summary').click();
  assert.equal(await uxWin.locator('#scan-details').evaluate(el => el.open), true);
  await uxWin.locator('#theme-choice').selectOption('light');
  assert.equal(await uxWin.locator('#scan-details').evaluate(el => el.open), true, 'clicking inside Settings must not close nested Session log');
  await uxWin.locator('#theme-choice').selectOption('dark');
  await uxWin.locator('#theme-choice').selectOption('auto');
  await uxWin.keyboard.press('Escape');
  assert.equal(await uxWin.locator('#settings').evaluate(el => el.open), false);

  const focused = () => uxWin.evaluate(() => {
    const active = document.activeElement;
    const box = active.getBoundingClientRect();
    return { id: active.id, covered: !active.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
  });
  const filtersOpen = () => uxWin.locator('#results-options').isVisible();
  await uxWin.locator('#results-tools-toggle').focus();
  await uxWin.keyboard.press('Enter');
  const reached = [];
  for (let step = 0; step < 5; step++) {
    await uxWin.keyboard.press('Tab');
    const at = await focused();
    assert.equal(at.covered, false, `Tab ${step + 1} after opening Filters lands on a hidden control (${at.id})`);
    reached.push(at.id);
  }
  assert.deepEqual(reached.slice(0, 3), ['results-min', 'results-kind', 'toggle-details']);
  assert.equal(await filtersOpen(), false, 'tabbing out of Filters closes it');
  await uxWin.locator('#results-tools-toggle').focus();
  await uxWin.keyboard.press('Enter');
  await uxWin.keyboard.press('Tab');
  await uxWin.keyboard.press('Shift+Tab');
  assert.equal(await filtersOpen(), true, 'moving back to the Filters button keeps it open');
  await uxWin.keyboard.press('Shift+Tab');
  assert.equal(await filtersOpen(), false, 'tabbing back past Filters closes it');
  await uxWin.locator('#settings > summary').focus();
  await uxWin.keyboard.press('Enter');
  for (let step = 0; step < 8 && await uxWin.locator('#settings').evaluate(el => el.open); step++) await uxWin.keyboard.press('Tab');
  assert.equal(await uxWin.locator('#settings').evaluate(el => el.open), false, 'tabbing out of Settings closes it');
  assert.equal((await focused()).covered, false, 'focus leaving Settings stays visible');

  // All 3 same-title versions appear side by side, and Copy cleanup list uses bottom-up order.
  await fillSearch(uxWin, 'Numb');
  await uxWin.locator('.song-details').first().locator('summary').click();
  assert.equal(await uxWin.locator('.song-details').first().locator('.version-cell').count(), 3, 'all 3 same-title versions should appear side by side');
  assert.match(await uxWin.locator('.song-details').first().locator('.version-cell').first().textContent(), /First #1 · 2 copies/);
  await uxWin.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async text => { window.__copiedPlan = text; } },
    });
  });
  const staleExport = await uxWin.evaluate(async () => {
    const search = document.querySelector('#results-search');
    for (const character of ' x') {
      search.value += character;
      search.dispatchEvent(new InputEvent('input', { bubbles: true, data: character, inputType: 'insertText' }));
    }
    document.querySelector('#copy-cleanup').click();
    await Promise.resolve();
    return Boolean(window.__copiedPlan);
  });
  assert.equal(staleExport, false, 'a pending search must not export the stale unfiltered list');
  await fillSearch(uxWin, 'Numb');
  await uxWin.locator('#results-sort').selectOption('copies');
  await uxWin.locator('#copy-cleanup').click();
  await uxWin.waitForFunction(() => Boolean(window.__copiedPlan));
  const bottomUpPlan = await uxWin.evaluate(() => window.__copiedPlan);
  const bottomUpPositions = /^Positions to review, highest first: (.+)$/m.exec(bottomUpPlan)?.[1];
  assert.ok(bottomUpPositions, 'a copied cleanup list must include a playlist-wide bottom-up order');
  const orderedPositions = [...bottomUpPositions.matchAll(/#([\d,]+)/g)].map(([, position]) => Number(position.replaceAll(',', '')));
  assert.deepEqual(orderedPositions, [1445, 1301, 1201]);
  assert.ok(bottomUpPlan.indexOf('Apple Music ID: 1244') < bottomUpPlan.indexOf('Apple Music ID: 1000'),
    'cleanup copy always uses bottom-up order, independent of the display sort');
  assert.match(bottomUpPlan, /Filtered cleanup list: 3 of 1,200 repeated songs\./);
  await captureEvidence(uxWin, 'cleanup-list-380.png');
  await uxWin.setViewportSize({ width: 240, height: 360 });
  await uxWin.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await uxWin.emulateMedia({ colorScheme: 'dark' });
  await uxWin.locator('#results-feedback').waitFor({ state: 'visible' });
  await uxWin.evaluate(() => {
    const row = document.querySelector('#duplicate-list li');
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'end' });
  });
  assert.equal(await uxWin.evaluate(() => {
    const row = document.activeElement.getBoundingClientRect();
    const feedback = document.querySelector('#results-feedback').getBoundingClientRect();
    return row.top >= 0 && row.bottom <= feedback.top + 1 && feedback.left >= 0 && feedback.right <= innerWidth;
  }), true, 'the narrow copy confirmation must leave focused rows visible');
  await captureEvidence(uxWin, 'cleanup-list-dark-240.png');
  await fillSearch(uxWin, 'no such song');
  assert.equal(await uxWin.locator('#cleanup-actions').isHidden(), true, 'cleanup actions hide when no songs match');
  await uxWin.close();
  console.log('PASS: full-width 380px search, progressive controls, Escape filter close, active filter badge/reset, Settings log stability, 3+ version comparison, and bottom-up cleanup export');

  // Scan startup claims the results before awaiting the per-tab scan lock, so Clear cannot interleave.
  await popup.evaluate(() => localStorage.clear());
  const scanClearWin = await openFreshPinned();
  await clickScanAndComplete(scanClearWin);
  await apple.evaluate(() => { window.fixtureDelay = 500; window.requests = []; });
  const clearWasEnabled = await scanClearWin.evaluate(() => {
    document.querySelector('#settings').open = true;
    document.querySelector('#scan').click();
    const clear = document.querySelector('#clear-results');
    const enabled = !clear.disabled;
    clear.click();
    return enabled;
  });
  assert.equal(clearWasEnabled, false, 'Clear must already be disabled when Scan startup waits for the tab lock');
  await waitScanComplete(scanClearWin);
  assert.equal(await scanClearWin.locator('#duplicate-list li').count(), 1);
  assert.equal(await scanClearWin.evaluate(() => localStorage.getItem('amdf:last-scan:v1') !== null), true);
  await scanClearWin.close();
  console.log('PASS: scan startup serializes with Clear before waiting for the tab lock');

  // A failed reconnect of the same playlist must not discard uncached results that are still the last valid scan.
  await popup.evaluate(() => localStorage.clear());
  const reconnectWin = await openFreshPinned();
  await reconnectWin.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__restoreStorageSetItem = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === 'amdf:last-scan:v1') throw new DOMException('full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await clickScanAndComplete(reconnectWin);
  await reconnectWin.evaluate(() => window.__restoreStorageSetItem());
  await apple.evaluate(() => { window.scenario = 'huge'; window.requests = []; });
  await reconnectWin.locator('#scan').click();
  await reconnectWin.waitForFunction(() => document.querySelector('#status').dataset.code === 'LIMIT');
  await apple.evaluate(() => { window.scenario = 'unavailable'; window.requests = []; });
  await refocus(reconnectWin);
  await reconnectWin.waitForFunction(() => document.querySelector('#status-title').textContent === 'Showing last scan', null, { timeout: 5_000 });
  assert.equal(await reconnectWin.locator('#duplicate-list li').count(), 1,
    'a failed same-playlist reconnect must preserve uncached results');
  assert.match(await reconnectWin.locator('#status-problem').textContent(), /player hasn't finished loading/);
  await reconnectWin.close();
  console.log('PASS: failed same-playlist reconnect preserves uncached results');

  // Regionless catalog results belong to the storefront they scanned. A player storefront
  // change is a freshness change even when every playlist marker is unchanged.
  await popup.evaluate(() => localStorage.clear());
  await apple.evaluate(() => {
    window.scenario = 'duplicates'; window.storefrontId = 'us'; window.requests = []; window.fixtureDelay = 25;
    history.replaceState({}, '', '/playlist/fixture/pl.fixture');
  });
  const regionalWin = await openFreshPinned({ path: '/playlist/fixture/pl.fixture' });
  await clickScanAndComplete(regionalWin);
  await apple.evaluate(() => { window.storefrontId = 'gb'; window.requests = []; });
  await refocus(regionalWin);
  await changedNotice(regionalWin);
  assert.match(await regionalWin.locator('#status-detail').textContent(), /The playlist changed since this scan/);
  await regionalWin.close();
  await apple.evaluate(() => { delete window.storefrontId; });
  console.log('PASS: regionless catalog freshness notices a player storefront change');

  assert.deepEqual([...requestOrigins].sort(), ['https://music.apple.com', 'https://playlist-duplicate-finder.test'],
    'the popup and fixtures must not contact any other origin');
  assert.deepEqual(pageErrors, []);
  console.log(`PASS: ${scenarioCount} UI fixture scenarios across both API versions; no popup runtime exceptions`);
  console.log('UNVERIFIED by fixtures: installation/activeTab (covered separately by test:extension), live Apple Music, branded Chrome/Edge');
} finally {
  await browser?.close();
}
