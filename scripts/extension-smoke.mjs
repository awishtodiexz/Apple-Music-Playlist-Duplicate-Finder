import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { auditAccessibility } from './a11y-audit.mjs';
import { fixture } from './fixtures/player.mjs';

// Full bundled Chromium supports headless unpacked extensions and CDP action invocation.
// No chrome.* APIs, activeTab grants, or script injection are mocked in this suite.
await mkdir('.cache', { recursive: true });
const profile = await mkdtemp(resolve('.cache/extension-profile-'));
const { version } = JSON.parse(await readFile('public/manifest.json', 'utf8'));
const timeoutMs = Number(process.env.AMDF_TEST_TIMEOUT_MS ?? 30_000);
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1_000) throw new Error('AMDF_TEST_TIMEOUT_MS must be at least 1000');
let context;
async function until(operation, description) {
  const deadline = Date.now() + timeoutMs;
  let lastTransient;
  while (Date.now() < deadline) {
    try {
      const value = await operation();
      if (value) return value;
    } catch (error) {
      // Polling a native popup can briefly race a destroyed execution context.
      // Other errors still fail immediately instead of hiding a real defect.
      if (!/Cannot find (?:default execution )?context|Execution context was destroyed|Inspected target navigated|Target closed|Session closed|No session with given id/.test(error.message)) throw error;
      lastTransient = error;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out: ' + description + (lastTransient ? ` (last transient error: ${lastTransient.message})` : ''));
}
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', headless: true, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--disable-component-update', '--disable-background-networking'],
  });
  context.setDefaultTimeout(timeoutMs);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://music.apple.com') return route.fulfill({ contentType: 'text/html', body: fixture });
    if (url.origin === 'https://blocked.test') return route.fulfill({ contentType: 'text/html', body: '<title>Different origin</title>' });
    if (url.protocol === 'chrome-extension:') return route.continue();
    return route.abort();
  });
  const apple = context.pages()[0] ?? await context.newPage();
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: resolve('dist') });
  assert.match(id, /^[a-p]{32}$/);
  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const diagnostic = await context.newPage();
  await diagnostic.goto(`chrome-extension://${id}/popup.html`);
  const denied = await diagnostic.evaluate(async () => {
    for (const tab of await chrome.tabs.query({})) {
      if (tab.id === undefined || tab.url?.startsWith('chrome-extension:')) continue;
      try { await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true }); }
      catch { return true; }
    }
    return false;
  });
  assert.equal(denied, true);
  await diagnostic.close();
  console.log('PASS: production extension installed; injection denied before action invocation');

  // Toolbar popups are CDP "other" targets, not Playwright Page objects. Attach
  // directly so the test drives the actual popup rather than an ordinary tab.
  let sequence = 0;
  async function attach(targetId) {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
    async function send(method, params = {}) {
      const messageId = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error('Popup CDP command timed out: ' + method)); }, timeoutMs);
        const receive = event => {
          if (event.sessionId !== sessionId) return;
          const message = JSON.parse(event.message);
          if (message.id !== messageId) return;
          cleanup();
          if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
        };
        const cleanup = () => { clearTimeout(timer); cdp.off('Target.receivedMessageFromTarget', receive); };
        cdp.on('Target.receivedMessageFromTarget', receive);
        cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: messageId, method, params }) })
          .catch(error => { cleanup(); reject(error); });
      });
    }
    await send('Runtime.runIfWaitingForDebugger');
    return {
      async evaluate(fn) {
        const result = await send('Runtime.evaluate', { expression: `(${fn.toString()})()`, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error('Popup evaluation failed');
        return result.result.value;
      },
      reload: () => send('Page.reload'),
      close: () => cdp.send('Target.closeTarget', { targetId }),
    };
  }
  let activePopup;
  // The badge is scoped to the scanned tab (the popup's own active-tab query);
  // the global badge must stay empty so other tabs never show this count.
  const badgeIs = (popup, expected) => popup.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return { tab: await chrome.action.getBadgeText({ tabId: tab.id }), global: await chrome.action.getBadgeText({}) };
  }).then(badge => badge.tab === expected && badge.global === '');
  async function open(scenario, mode = 'v3') {
    if (!activePopup) await apple.bringToFront();
    if (activePopup) await activePopup.evaluate(() => localStorage.clear());
    await apple.evaluate(({ scenario, mode }) => {
      window.scenario = scenario; window.apiMode = mode; window.requests = []; window.fixtureDelay = 25;
      history.replaceState({}, '', '/us/library/playlist/p.fixture');
    }, { scenario, mode });
    let previousDocument;
    if (activePopup) {
      // Target.closeTarget acknowledges before Windows has necessarily destroyed
      // its native popup widget. Reopening immediately can toggle that old widget
      // instead of creating a new target. Reload this real toolbar popup between
      // fixtures, and require a new document before accepting initialization.
      previousDocument = await activePopup.evaluate(() => performance.timeOrigin);
      await activePopup.reload();
    } else {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
      const tab = targetInfos.find(target => target.url === apple.url());
      assert.ok(tab);
      await cdp.send('Extensions.triggerAction', { id, targetId: tab.targetId });
      const isToolbarPopup = target => {
        if (target.type !== 'other' && target.type !== 'page') return false;
        if (!target.url) return false;
        try {
          const url = new URL(target.url);
          return url.protocol === 'chrome-extension:' && url.host === id &&
            url.pathname === '/popup.html' && !url.searchParams.has('tab');
        } catch {
          return false;
        }
      };
      let target;
      try {
        target = await until(async () => (await cdp.send('Target.getTargets')).targetInfos.find(isToolbarPopup),
          'actual toolbar popup target');
      } catch (error) {
        const { targetInfos: diagnosticTargets } = await cdp.send('Target.getTargets');
        throw new Error(`${error.message}; open targets: ` +
          diagnosticTargets.map(target => `${target.type}:${target.url || '(blank)'}`).join(', '));
      }
      activePopup = await attach(target.targetId);
    }
    await until(async () => {
      let state;
      try {
        state = await activePopup.evaluate(() => ({ document: performance.timeOrigin,
          title: document.querySelector('#status-title')?.textContent }));
      } catch (error) {
        if (/Cannot find (?:default execution )?context|Execution context was destroyed|Inspected target navigated|No session with given id|Session closed|Target closed/.test(error.message)) return false;
        throw error;
      }
      return state.document !== previousDocument && ['Review first, remove in Apple Music', 'Could not connect'].includes(state.title);
    }, 'fresh popup initialization for ' + scenario);
    assert.equal(await activePopup.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 0);
    // Existing popup scenarios exercise the saved inline-scan choice.
    await activePopup.evaluate(() => {
      const option = document.querySelector('#scan-window');
      option.checked = false;
      option.dispatchEvent(new Event('change'));
    });
    return activePopup;
  }
  async function scan(popup) {
    assert.equal(await popup.evaluate(() => document.querySelector('#status-title').textContent), 'Review first, remove in Apple Music');
    await popup.evaluate(() => document.querySelector('#scan').click());
    await until(() => popup.evaluate(() => !document.querySelector('#scan').disabled), 'scan completion');
  }
  // Chrome sizes a toolbar popup from a tiny provisional viewport, so a width tied to
  // the viewport (vw, %, or a media query) collapses it. The designed width is 380px.
  // Once the document scrolls, Chrome adds one vertical scrollbar column outside it.
  const assertPopupWidth = async (popup, state) => {
    const { innerWidth, bodyWidth } = await popup.evaluate(() => ({
      innerWidth: window.innerWidth, bodyWidth: document.body.getBoundingClientRect().width }));
    assert.equal(bodyWidth, 380, `toolbar popup body width ${state}`);
    assert.ok(innerWidth >= 380 && innerWidth <= 395, `toolbar popup viewport width ${state} was ${innerWidth}`);
    return innerWidth;
  };
  for (const mode of ['legacy', 'v3']) {
    const popup = await open('duplicates', mode);
    assert.equal(await assertPopupWidth(popup, 'at ready'), 380, 'ready popup has no scrollbar column');
    await scan(popup);
    await assertPopupWidth(popup, 'after scan');
    assert.equal(await popup.evaluate(() => document.querySelector('#status-title').textContent), 'Scan complete');
    assert.equal(await popup.evaluate(() => document.querySelector('#version').textContent), `v${version}`);
    await popup.evaluate(() => document.querySelector('.song-details summary').click());
    assert.equal(await popup.evaluate(() => document.querySelector('.positions').textContent.replace(/\u00a0/g, ' ')), 'First occurrence #1 Extra copies #101 · #245');
    assert.equal(await popup.evaluate(() => document.querySelector('.copy-count').textContent), '2 extra');
    // The real toolbar popup shows the first result near the top instead of below the fold.
    const firstRowTop = await popup.evaluate(() => Math.round(document.querySelector('#duplicate-list li').getBoundingClientRect().top));
    // The result headline and scan button lead, with the first collapsed song still above the fold.
    assert.ok(firstRowTop <= 420, `first result row starts at ${firstRowTop}px in the real popup`);
    assert.equal(await popup.evaluate(() => document.querySelectorAll('#results-scroll[tabindex], #results-scroll[role]').length), 0);
    assert.deepEqual(await popup.evaluate(() => [...document.querySelectorAll('img')].map(image => ({
      source: image.getAttribute('src'), local: image.src.startsWith(chrome.runtime.getURL('')), alt: image.getAttribute('alt'),
    }))), [{ source: 'icon-32.png', local: true, alt: '' }], 'the only raster image is the local header brand mark');
    // Connect metadata (reused as the scan baseline) + 3 track pages + validation metadata.
    assert.equal((await apple.evaluate(() => window.requests)).length, 5);
    assert.deepEqual(await popup.evaluate(() => chrome.runtime.getManifest().permissions), ['activeTab', 'scripting']);
    assert.equal(await popup.evaluate(() => chrome.runtime.getManifest().version), version);
    const audit = await popup.evaluate(auditAccessibility);
    assert.deepEqual(audit.findings, [], `${mode} installed popup accessibility findings:\n${audit.findings.join('\n')}`);
    assert.ok(audit.checkedControls > 0, 'installed popup must expose controls');
    console.log(`PASS (${mode}): toolbar popup, real activeTab grant, MAIN injection, pagination, safe rendering and accessibility`);
  }
  for (const [scenario, title, message] of [
    ['unavailable', 'Could not connect', /hasn't finished loading/],
    ['auth', 'Could not connect', /Sign in/], ['expired', 'Scan failed', /Sign in/],
    ['malformed', 'Scan failed', /unexpected response/], ['resolvedError', 'Scan failed', /Sign in/],
  ]) {
    const popup = await open(scenario);
    if (title === 'Scan failed') await scan(popup);
    assert.equal(await popup.evaluate(() => document.querySelector('#status-title').textContent), title);
    assert.match(await popup.evaluate(() => document.querySelector('#status-detail').textContent), message);
    assert.equal(await popup.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 0);
  }
  console.log('PASS: unavailable MusicKit, unauthorised/expired session, changed response format, no partial results');
  const popup = await open('duplicates');
  // A long in-page delay proves the popup does not wait for the request to finish.
  await apple.evaluate(() => { window.fixtureDelay = 3000; });
  await popup.evaluate(() => document.querySelector('#scan').click());
  await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')), null, { timeout: timeoutMs });
  const cancelStarted = Date.now();
  await popup.evaluate(() => document.querySelector('#cancel').click());
  await until(() => popup.evaluate(() => document.querySelector('#status-title').textContent === 'Scan cancelled'), 'cancellation');
  const cancelMs = Date.now() - cancelStarted;
  assert.ok(cancelMs < 2000, `Cancellation took ${cancelMs}ms; it should not wait for the 3000ms request`);
  assert.equal(await popup.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 0);
  assert.ok(await apple.evaluate(() => (window.abortedRequests || 0) > 0), 'v3 cancellation should abort the page request');
  await apple.evaluate(() => { window.fixtureDelay = 25; });
  await popup.evaluate(() => document.querySelector('#scan').click());
  await until(() => popup.evaluate(() => !document.querySelector('#scan').disabled), 'rescan');
  assert.equal(await popup.evaluate(() => document.querySelector('#status-title').textContent), 'Scan complete');
  console.log(`PASS: real extension cancellation settled in ${cancelMs}ms and a successful independent rescan followed`);

  // A failed rescan in the real extension keeps the completed result and badge.
  const resilient = await open('duplicates');
  await scan(resilient);
  assert.equal(await resilient.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 1);
  await until(() => badgeIs(resilient, '1'), 'badge after completed scan');
  await apple.evaluate(() => { window.scenario = 'malformed'; });
  await resilient.evaluate(() => document.querySelector('#scan').click());
  await until(() => resilient.evaluate(() => !document.querySelector('#scan').disabled), 'failed rescan');
  assert.equal(await resilient.evaluate(() => document.querySelector('#status-title').textContent), 'Scan failed');
  assert.match(await resilient.evaluate(() => document.querySelector('#status-detail').textContent), /Showing your last scan from/);
  assert.equal(await resilient.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 1);
  await resilient.evaluate(() => document.querySelector('.song-details summary').click());
  assert.equal(await resilient.evaluate(() => document.querySelector('.positions').textContent.replace(/\u00a0/g, ' ')), 'First occurrence #1 Extra copies #101 · #245');
  await until(() => badgeIs(resilient, '1'), 'badge after failed rescan');
  await apple.evaluate(() => { window.scenario = 'duplicates'; });
  await resilient.evaluate(() => document.querySelector('#scan').click());
  await until(() => resilient.evaluate(() => !document.querySelector('#scan').disabled), 'recovered rescan');
  assert.equal(await resilient.evaluate(() => document.querySelector('#status-title').textContent), 'Scan complete');
  console.log('PASS: failed rescan preserves the last completed result, badge and Clear action');

  // Reloading the real popup restores the completed scan from extension storage.
  await resilient.reload();
  await until(async () => {
    try {
      return await resilient.evaluate(() => document.querySelector('#status-title')?.textContent === 'Showing last scan');
    } catch {
      return false;
    }
  }, 'cached last scan after popup reload');
  assert.equal(await resilient.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 1);
  await until(() => badgeIs(resilient, '1'), 'badge after cached restore');
  console.log('PASS: real popup reload restores the cached completed scan and badge');

  // Pop-out: reload the existing toolbar popup instead of closing and reopening
  // the native Windows popup widget, which can race and leave no target behind.
  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const popper = await open('duplicates');
  assert.equal(await popper.evaluate(() => document.querySelector('#pop-out').hidden), false);
  await popper.evaluate(() => document.querySelector('#pop-out').click());
  const popTarget = await until(async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(target => target.url.includes('/popup.html?tab=')), 'pop-out window target');
  const popped = await attach(popTarget.targetId);
  await until(async () => {
    try {
      return (await popped.evaluate(() => document.querySelector('#playlist-name').textContent)).includes('My playlist');
    } catch {
      return false;
    }
  }, 'pop-out window connection');
  assert.equal(await popped.evaluate(() => document.querySelector('#pop-out').hidden), true);
  assert.equal(await popped.evaluate(async () => {
    const { id: windowId } = await chrome.windows.getCurrent();
    const windows = await chrome.windows.getAll({ windowTypes: ['popup'] });
    return windows.some(window => window.id === windowId) &&
      chrome.extension.getViews({ windowId }).some(view => view.location.href === location.href);
  }), true, 'Chromium must discover the installed popup view for its browser window');
  // The pop-out stays open when its tab moves on. With only activeTab and scripting, tabs.onUpdated
  // still reports the move (including Apple Music's same-document navigation), so it must not keep
  // offering "Scan again" for a page that is no longer a playlist.
  const popoutTitle = () => popped.evaluate(() => document.querySelector('#status-title').textContent);
  await apple.evaluate(() => history.pushState({}, '', '/us/browse'));
  await until(async () => (await popoutTitle()) === 'Open a playlist', 'pop-out notices its tab left the playlist');
  assert.equal(await popped.evaluate(() => document.querySelector('#scan').hidden), true);
  assert.equal(await popped.evaluate(() => document.querySelector('#status').dataset.error), 'false');
  await apple.evaluate(() => history.pushState({}, '', '/us/library/playlist/p.fixture'));
  await until(async () => ['Review first, remove in Apple Music', 'Showing last scan'].includes(await popoutTitle()), 'pop-out reconnects when its tab returns');
  await popped.close();
  console.log('PASS: pop-out window opens from the real toolbar popup, connects to the same tab and follows it off the playlist');

  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const handoff = await open('duplicates');
  await handoff.evaluate(() => localStorage.removeItem('amdf:scan-window:v1'));
  await handoff.reload();
  // Polled straight after a reload, so the new document may not have its controls parsed yet.
  await until(() => handoff.evaluate(() => document.querySelector('#scan')?.disabled === false &&
    document.querySelector('#scan-window')?.checked === true), 'default scan-window preference');
  assert.equal(await handoff.evaluate(() => document.querySelector('#scan-window').checked), true);
  await apple.evaluate(() => { window.fixtureDelay = 500; window.requests = []; });
  await handoff.evaluate(() => document.querySelector('#scan').click());
  const scanTarget = await until(async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(target => target.url.includes('/popup.html?tab=')), 'automatic scan window');
  const scanWindow = await attach(scanTarget.targetId);
  await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')));
  // Close the original toolbar popup if Chrome has not already dismissed it,
  // then focus the music tab while the independent window continues scanning.
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.url === `chrome-extension://${id}/popup.html`) await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }
  activePopup = null;
  await apple.bringToFront();
  await until(() => scanWindow.evaluate(() => document.querySelector('#status-title').textContent === 'Scan complete'),
    'scan finishes after original popup closes and focus moves away');
  assert.equal(await scanWindow.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 1);
  // The scan window's title carries the outcome, so a background window is readable in the taskbar.
  assert.equal(await scanWindow.evaluate(() => document.title), '1 duplicate song · <img src=x onerror=alert(1)> My playlist — Duplicate Finder');
  assert.equal(await scanWindow.evaluate(() => new URL(location.href).searchParams.has('scan')), false);
  assert.equal(await scanWindow.evaluate(() => document.querySelectorAll('#checklist-toggle, #removal-checklist, #verify-changes').length), 0);
  await apple.evaluate(() => { window.fixtureDelay = 25; window.scenario = 'distinct'; });
  await scanWindow.evaluate(() => document.querySelector('#scan').click());
  await until(() => scanWindow.evaluate(() => document.querySelector('#status-title').textContent === 'No duplicate songs'), 'rescan');
  assert.match(await scanWindow.evaluate(() => document.querySelector('#comparison-summary').textContent),
    /2 fewer extra copies · 0 extra copies now/);
  const audit = await scanWindow.evaluate(auditAccessibility);
  assert.deepEqual(audit.findings, []);
  await scanWindow.evaluate(() => localStorage.clear());
  // With the scan window still open for this tab, Open in a window must focus it
  // through the real runtime.getContexts path rather than duplicating the window.
  // Real Chromium reports popup-type windows as TAB contexts, which the mocked
  // suite cannot prove; only this installed-extension run can.
  const dedupe = await open('duplicates');
  await until(() => dedupe.evaluate(() => document.querySelector('#pop-out')?.hidden === false), 'pop-out action in toolbar popup');
  const popoutTargets = async () => (await cdp.send('Target.getTargets')).targetInfos
    .filter(target => target.url.includes('/popup.html?tab=')).length;
  const windowsBefore = await popoutTargets();
  await dedupe.evaluate(() => document.querySelector('#pop-out').click());
  // A negative assertion needs a settle window: a duplicated window appears in
  // the target list within a few hundred milliseconds of the click.
  await new Promise(resolve => setTimeout(resolve, 1_500));
  assert.equal(await popoutTargets(), windowsBefore, 'Open in a window must not duplicate the scan window');
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.url === `chrome-extension://${id}/popup.html`) await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }
  activePopup = null;
  await scanWindow.close();
  console.log('PASS: default scan window survives toolbar-popup closure and focus loss; real extension rescan comparison');

  // A pop-out that lost its activeTab grant across a cross-origin navigation must
  // recover when the toolbar popup hands a scan back to it after the tab returns.
  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const recoveryLauncher = await open('duplicates');
  await recoveryLauncher.evaluate(() => document.querySelector('#pop-out').click());
  const recoveryTarget = await until(async () => (await cdp.send('Target.getTargets')).targetInfos
    .find(target => target.url.includes('/popup.html?tab=')), 'cross-origin recovery pop-out');
  const recoveryWindow = await attach(recoveryTarget.targetId);
  await until(async () => ['Review first, remove in Apple Music', 'Showing last scan'].includes(
    await recoveryWindow.evaluate(() => document.querySelector('#status-title')?.textContent)), 'recovery pop-out connection');
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.url === `chrome-extension://${id}/popup.html`) await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }
  activePopup = null;
  await apple.goto('https://blocked.test/');
  await until(async () => ['Open a playlist', 'Could not connect'].includes(
    await recoveryWindow.evaluate(() => document.querySelector('#status-title')?.textContent)), 'pop-out notices cross-origin navigation');
  await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
  const grantPopup = await open('duplicates');
  await grantPopup.evaluate(() => {
    const option = document.querySelector('#scan-window');
    option.checked = true;
    option.dispatchEvent(new Event('change'));
  });
  const recoveryWindowsBefore = (await cdp.send('Target.getTargets')).targetInfos
    .filter(target => target.url.includes('/popup.html?tab=')).length;
  await grantPopup.evaluate(() => document.querySelector('#scan').click());
  await until(() => recoveryWindow.evaluate(() => document.querySelector('#status-title').textContent === 'Scan complete'),
    'toolbar scan handoff recovers a cross-origin pop-out');
  assert.equal((await cdp.send('Target.getTargets')).targetInfos
    .filter(target => target.url.includes('/popup.html?tab=')).length, recoveryWindowsBefore,
    'the recovery handoff must not duplicate the pop-out');
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.url === `chrome-extension://${id}/popup.html`) await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }
  activePopup = null;
  console.log('PASS: cross-origin navigation and return recover through a toolbar scan handoff');

  // While that pop-out is scanning the tab, an inline toolbar scan must not start
  // a second scan of the same player.
  await recoveryWindow.evaluate(() => localStorage.clear());
  await apple.evaluate(() => { window.scenario = 'duplicates'; window.requests = []; window.fixtureDelay = 2_500; });
  await recoveryWindow.evaluate(() => document.querySelector('#scan').click());
  await apple.waitForFunction(() => window.requests.some(path => path.includes('/tracks?')), null, { polling: 50 });
  const concurrent = await open('duplicates');
  await concurrent.evaluate(() => document.querySelector('#scan').click());
  await new Promise(resolve => setTimeout(resolve, 400));
  let inlineTitle = '(closed)';
  try {
    inlineTitle = await concurrent.evaluate(() => document.querySelector('#status-title').textContent);
  } catch (error) {
    if (!/Target closed|Session closed|No session with given id/.test(error.message)) throw error;
  }
  assert.notEqual(inlineTitle, 'Scanning playlist…', 'the inline popup must not start a concurrent scan');
  assert.equal(await apple.evaluate(() => window.requests.filter(path => path.includes('/tracks?')).length), 0,
    'blocked inline scan must not issue duplicate /tracks? requests');
  await apple.evaluate(() => { window.fixtureDelay = 25; });
  await until(() => recoveryWindow.evaluate(() => document.querySelector('#status-title').textContent === 'Scan complete'),
    'the original pop-out scan completes');
  await recoveryWindow.evaluate(() => localStorage.clear());
  await recoveryWindow.close();
  for (const target of (await cdp.send('Target.getTargets')).targetInfos) {
    if (target.url === `chrome-extension://${id}/popup.html`) await cdp.send('Target.closeTarget', { targetId: target.targetId });
  }
  activePopup = null;
  console.log('PASS: concurrent inline scan is blocked while a pop-out scans the same tab');

  const blocked = await open('duplicates');
  await apple.goto('https://blocked.test/');
  await blocked.evaluate(() => document.querySelector('#scan').click());
  await until(() => blocked.evaluate(() => !document.querySelector('#scan').disabled), 'revoked injection failure');
  assert.equal(await blocked.evaluate(() => document.querySelector('#status-title').textContent), 'Scan failed');
  assert.match(await blocked.evaluate(() => document.querySelector('#status-detail').textContent), /could not access this tab/);
  assert.equal(await blocked.evaluate(() => document.querySelectorAll('#duplicate-list li').length), 0);
  console.log('PASS: cross-origin navigation revokes activeTab; blocked injection shows an error without results');

  console.log('UNVERIFIED: live Apple Music, account/region variants, branded Chrome/Edge toolbar behavior');
} finally {
  await context?.close();
  // profile is the unique directory created above, inside this worktree.
  assert.ok(profile.startsWith(resolve('.cache') + sep), 'Refuse cleanup outside the test cache');
  await rm(profile, { recursive: true, force: true });
}
