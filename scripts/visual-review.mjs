import { fixture } from './fixtures/player.mjs';
import { readFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const outDir = process.env.AMDF_VISUAL_DIR || 'artifacts/visual-review';
await mkdir(outDir, { recursive: true });
const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const context = await browser.newContext({ viewport: { width: 380, height: 640 }, colorScheme: 'light' });
context.setDefaultTimeout(20_000);
await context.route('https://music.apple.com/**', route => route.fulfill({ contentType: 'text/html', body: fixture }));
const assets = new Map(await Promise.all(['popup.html', 'popup.css', 'popup.js'].map(async name =>
  [name, await readFile('dist/' + name, 'utf8')])));
await context.route('https://playlist-duplicate-finder.test/**', route => {
  const name = new URL(route.request().url()).pathname.slice(1);
  const types = { 'popup.html': 'text/html', 'popup.css': 'text/css', 'popup.js': 'text/javascript' };
  return route.fulfill({ status: assets.has(name) ? 200 : 404, body: assets.get(name) || '',
    contentType: types[name] || 'text/plain',
    headers: { 'Content-Security-Policy': manifest.content_security_policy.extension_pages } });
});
const apple = await context.newPage();
await apple.goto('https://music.apple.com/us/library/playlist/p.fixture');
const popup = await context.newPage();
popup.on('pageerror', error => console.error('POPUP ERROR', error.message));
await popup.exposeBinding('readPlayerUrl', () => apple.url());
await popup.exposeBinding('executeInPlayer', async (_source, payload) => apple.evaluate(
  ({ functionSource, request }) => (0, eval)('(' + functionSource + ')')(request), payload,
));
const installChromeMock = version => {
  if (location.search.includes('reset')) {
    localStorage.clear();
    localStorage.setItem('amdf:scan-window:v1', 'false');
  }
  window.chrome = {
    runtime: { getManifest: () => ({ version }), getURL: path => 'https://playlist-duplicate-finder.test/' + path },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    tabs: {
      query: async () => [{ id: 1, url: await window.readPlayerUrl() }],
      get: async () => ({ id: 1, url: await window.readPlayerUrl() }),
      onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} },
    },
    scripting: { executeScript: async ({ target, world, func, args }) => {
      if (world !== 'MAIN') throw new Error('Unexpected injection');
      return [{ frameId: 0, result: await window.executeInPlayer({ functionSource: func.toString(), request: args[0] }) }];
    } },
  };
};
await popup.addInitScript(installChromeMock, manifest.version);
const popupUrl = 'https://playlist-duplicate-finder.test/popup.html';

const palette = ['#a6611a', '#314f7c', '#7d3c68', '#28766f', '#b23a48', '#5d6f31', '#7251a2', '#936639'];
const artists = [
  ['Kanye West', 'The College Dropout', ['Jesus Walks', 'Never Let Me Down', 'The New Workout Plan']],
  ['Solange', 'A Seat at the Table', ['Cranes in the Sky', 'Don\'t Touch My Hair', 'Mad']],
  ['Kendrick Lamar', 'good kid, m.A.A.d city', ['Money Trees', 'Swimming Pools', 'Sing About Me']],
  ['Bon Iver', '22, A Million', ['22 (OVER S∞∞N)', '715 - CRΞΞKS', '33 “GOD”']],
  ['Alabama Shakes', 'Sound & Color', ['Don\'t Wanna Fight', 'Gimme All Your Love', 'Future People']],
  ['Frank Ocean', 'Blonde', ['Nikes', 'Ivy', 'Pink + White']],
  ['The National', 'Boxer', ['Fake Empire', 'Mistaken for Strangers', 'Slow Show']],
  ['FKA twigs', 'LP1', ['Two Weeks', 'Pendulum', 'Video Girl']],
  ['Anderson .Paak', 'Malibu', ['The Season / Carry Me', 'Am I Wrong', 'Room in Here']],
  ['Mitski', 'Be the Cowboy', ['Nobody', 'Washing Machine Heart', 'Geyser']],
];
const titleA = ['Golden', 'Velvet', 'Static', 'Neon', 'Paper', 'Silver', 'Hollow', 'Electric', 'Amber', 'Midnight', 'Glass', 'Crimson', 'Floating', 'Secret', 'Northern', 'Luminous', 'Restless', 'Open', 'Tidal', 'Violet', 'Copper', 'Silent', 'Wild', 'Slow', 'Broken'];
const titleB = ['Hour', 'Lines', 'Weather', 'Windows', 'Mirrors', 'Satellites', 'Rivers', 'Morning', 'Cities', 'Signals', 'Gardens', 'Motion', 'Letters', 'Lights', 'Islands', 'Circles', 'Frames', 'Echoes', 'Roads', 'Waves', 'Shadows', 'Rooms', 'Seasons', 'Photographs', 'Machines', 'Feathers', 'Stones', 'Bridges', 'Fires', 'Coastlines', 'Avenues', 'Patterns', 'Harbor', 'Kites', 'Oceans', 'Fields', 'Ribbons', 'Noise', 'Skyline', 'Arcade'];
const duplicates = new Map([
  [4, { name: 'Numb', artist: 'Linkin Park', albumName: 'Meteora', durationMs: 187000, artworkColor: '#b48a33', catalogId: '91001' }],
  [88, { ref: 4 }], [213, { ref: 4 }],
  [9, { name: 'Midnight City', artist: 'M83', albumName: 'Hurry Up, We\'re Dreaming', durationMs: 243000, artworkColor: '#394b7d', catalogId: '91002' }],
  [54, { ref: 9 }],
  [17, { name: 'Blue in Green', artist: 'Miles Davis', albumName: 'Kind of Blue', durationMs: 337000, artworkColor: '#273e66', catalogId: '91003' }],
  [142, { ref: 17 }], [231, { ref: 17 }],
  [31, { name: 'Blue in Green', artist: 'Miles Davis', albumName: 'Miles Davis at Carnegie Hall', durationMs: 581000, artworkColor: '#6d322c', catalogId: '92003' }],
  [174, { ref: 31 }],
  [44, { name: 'Them Changes', artist: 'Thundercat', albumName: 'Drunk', durationMs: 188000, artworkColor: '#d76432', catalogId: '91004' }],
  [121, { ref: 44 }],
  [77, { name: 'Reckoner', artist: 'Radiohead', albumName: 'In Rainbows', durationMs: 290000, artworkColor: '#7e9a91', catalogId: '91005' }],
  [190, { ref: 77 }],
  [101, { name: 'Genesis', artist: 'Grimes', albumName: 'Visions', durationMs: 255000, artworkColor: '#9c4f75', catalogId: '91006' }],
  [222, { ref: 101 }],
]);
function visualTracks(length = 320) {
  const byPosition = new Map();
  for (const [position, spec] of duplicates) {
    const source = spec.ref ? duplicates.get(spec.ref) : spec;
    byPosition.set(position, { ...source, libraryId: `i.${position}` });
  }
  return Array.from({ length }, (_, index) => {
    const position = index + 1;
    if (byPosition.has(position)) return byPosition.get(position);
    const [artist, albumName, names] = artists[index % artists.length];
    const known = Math.floor(index / artists.length) % names.length;
    const name = index < artists.length * names.length ? names[known] :
      `${titleA[Math.floor(index / titleB.length) % titleA.length]} ${titleB[index % titleB.length]}`;
    return {
      name, artist, albumName,
      durationMs: 142000 + (index * 17311) % 244000,
      artworkColor: palette[index % palette.length],
      catalogId: String(70000 + index), libraryId: `i.${position}`,
    };
  });
}

async function setScenario(scenario, tracks = null) {
  await apple.evaluate(({ scenario, tracks }) => {
    window.scenario = scenario;
    window.fixtureDelay = 25;
    if (tracks) {
      window.visualTracks = tracks;
      window.visualPlaylistName = 'Late Night Drives';
    }
  }, { scenario, tracks });
}
async function loadPopup() {
  await popup.goto(`${popupUrl}?reset&visual=${Date.now()}`);
  await popup.locator('#scan').waitFor({ state: 'visible' });
}
async function scanNow() {
  await popup.locator('#scan').click();
  await popup.waitForFunction(() => document.querySelector('#scan')?.textContent === 'Scan again');
  await popup.waitForTimeout(320);
}
async function shot(name, options = { fullPage: true }) {
  // Full-page captures otherwise freeze sticky controls at whatever scroll position the
  // last interaction used, overlaying them on rows they do not visually cover at rest.
  if (options.fullPage !== false) await popup.evaluate(() => window.scrollTo(0, 0));
  await popup.screenshot({ path: `${outDir}/${name}.png`, ...options });
  console.log(name);
}

await setScenario('visual', visualTracks());
await loadPopup();
await popup.waitForFunction(() => !document.querySelector('#scan')?.disabled);
await shot('00-ready');
await apple.evaluate(() => { window.fixtureDelay = 90; });
await popup.locator('#scan').click();
await popup.waitForTimeout(210);
await shot('01-scanning');
await apple.evaluate(() => { window.fixtureDelay = 25; });
await popup.waitForFunction(() => document.querySelector('#scan')?.textContent === 'Scan again');
await popup.waitForTimeout(320);
await shot('02-completion-light');
await popup.locator('.song-details > summary').first().click();
await shot('03-expanded-light');
await popup.locator('.song-details').nth(1).locator('summary').click();
await popup.locator('.song-details').nth(3).locator('summary').click();
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('04-versions-expanded');
await popup.locator('#plan-visible').click();
await popup.waitForTimeout(80);
await shot('05-review-list');
await popup.locator('#results-options > summary').click();
await shot('06-filter-export');
await popup.emulateMedia({ colorScheme: 'dark' });
await popup.locator('#theme-toggle').click();
await popup.locator('#theme-toggle').click();
// Let the button background theme cross-fade settle before capturing.
await popup.waitForTimeout(220);
await popup.evaluate(() => {
  document.querySelectorAll('.song-details').forEach(details => { details.open = false; });
  window.scrollTo(0, 0);
});
await shot('07-dark-results');
await popup.evaluate(() => {
  document.querySelectorAll('.song-details').forEach((details, index) => { details.open = index < 3; });
  window.scrollTo(0, 0);
});
await shot('08-dark-expanded');

// Narrow pop-out reflow.
await popup.evaluate(() => { document.documentElement.dataset.window = 'pop-out'; });
await popup.setViewportSize({ width: 300, height: 640 });
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('09-popout-300');
await popup.setViewportSize({ width: 380, height: 640 });
await popup.evaluate(() => { delete document.documentElement.dataset.window; });

// Rescan comparison after the repeated versions are cleaned up outside the extension.
await apple.evaluate(() => {
  for (const position of [88, 213, 54, 142, 231, 174, 121, 190, 222]) {
    const track = window.visualTracks[position - 1];
    track.catalogId = `7${position}999`;
  }
});
await popup.locator('#scan').click();
await popup.waitForFunction(() => document.querySelector('#scan')?.textContent === 'Scan again');
await popup.waitForTimeout(320);
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('10-scan-comparison');

await popup.emulateMedia({ colorScheme: 'light' });
await popup.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
await setScenario('distinct');
await loadPopup();
await scanNow();
await shot('11-clean-completion');
await setScenario('empty');
await loadPopup();
await scanNow();
await shot('12-empty-playlist');
await setScenario('network');
await loadPopup();
await popup.locator('#scan').click();
await popup.waitForFunction(() => document.querySelector('#status')?.dataset.error === 'true');
await shot('13-network-error');

const largeTracks = visualTracks(2400);
for (let position = 401; position < 2300; position += 34) {
  largeTracks[position + 1] = { ...largeTracks[position - 1], libraryId: `i.${position + 2}` };
}
await setScenario('visual', largeTracks);
await loadPopup();
await scanNow();
await shot('14-large-library');

// Additional interaction, stress and recovery states for the final visual audit.
await setScenario('visual', visualTracks());
await apple.evaluate(() => { window.fixtureDelay = 650; });
await loadPopup();
await popup.waitForTimeout(90);
await shot('15-connecting-disabled', { fullPage: false });
await apple.evaluate(() => { window.fixtureDelay = 25; });
await popup.locator('#scan').waitFor({ state: 'visible' });
await scanNow();

await popup.locator('#settings > summary').click();
await shot('16-settings-open');
await popup.locator('#settings > summary').click();

await popup.locator('#scan').hover();
await shot('17-scan-hover', { fullPage: false });
await popup.mouse.move(0, 0);
for (let step = 0; step < 8; step++) {
  if (await popup.evaluate(() => document.activeElement?.id) === 'scan') break;
  await popup.keyboard.press('Tab');
}
await shot('18-scan-focus', { fullPage: false });
await popup.locator('#results-search').focus();
await shot('19-search-focus', { fullPage: false });
await popup.evaluate(() => document.activeElement?.blur());
await popup.locator('.song-details > summary').first().hover();
await popup.waitForTimeout(180);
await shot('20-row-hover', { fullPage: false });

await popup.locator('#results-options > summary').click();
await popup.locator('#results-kind').selectOption('potential');
await popup.waitForTimeout(160);
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('21-filter-possible-versions');
await popup.locator('#results-kind').selectOption('all');
await popup.locator('#results-search').fill('no such song');
await popup.waitForTimeout(180);
await shot('22-filter-empty', { fullPage: false });
await popup.locator('#reset-filters').click();
await popup.waitForTimeout(100);
await popup.evaluate(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async text => { window.__copiedResults = text; } },
  });
});
await popup.locator('#copy-results').click();
await popup.waitForTimeout(100);
await shot('23-copy-feedback', { fullPage: false });
await popup.locator('#results-options > summary').click();

const incompleteTracks = visualTracks();
for (const position of [2, 3, 5]) {
  incompleteTracks[position - 1] = {
    ...incompleteTracks[position - 1], catalogId: undefined, libraryId: `entry-${position}`,
  };
}
await setScenario('visual', incompleteTracks);
await loadPopup();
await scanNow();
await shot('24-incomplete-identification');

await popup.evaluate(() => { document.documentElement.dataset.window = 'pop-out'; });
await popup.setViewportSize({ width: 240, height: 640 });
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('25-popout-240');
await popup.setViewportSize({ width: 380, height: 320 });
await popup.locator('#results-options > summary').click();
await popup.evaluate(() => window.scrollTo(0, 520));
await shot('26-short-viewport-sticky', { fullPage: false });
await popup.setViewportSize({ width: 380, height: 640 });
await popup.evaluate(() => { delete document.documentElement.dataset.window; window.scrollTo(0, 0); });

const longTracks = visualTracks();
longTracks[3] = {
  ...longTracks[3],
  name: 'A very long song title that keeps going through multiple clauses and remix credits without giving the row a natural place to stop',
  artist: 'An Extremely Long Artist Name Featuring Several Collaborators',
  albumName: 'A Very Long Album Title With Deluxe Edition Bonus Disc Parenthetical Metadata',
};
longTracks[87] = { ...longTracks[3], libraryId: 'i.88' };
await setScenario('visual', longTracks);
await loadPopup();
await scanNow();
await shot('27-long-names-collapsed');
await popup.locator('.song-details > summary').first().click();
await shot('28-long-names-expanded');

const manyPositionsTracks = visualTracks(320);
for (let position = 5; position <= 305; position += 3) {
  manyPositionsTracks[position - 1] = { ...manyPositionsTracks[3], libraryId: `i.${position}` };
}
await setScenario('visual', manyPositionsTracks);
await loadPopup();
await scanNow();
await popup.locator('.song-details > summary').first().click();
await popup.locator('.more-positions').click();
await popup.waitForTimeout(80);
await popup.mouse.move(2, 2);
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('29-many-positions');

await setScenario('visual', visualTracks());
await loadPopup();
await scanNow();
await apple.evaluate(() => { window.scenario = 'network'; });
await popup.locator('#scan').click();
await popup.waitForFunction(() => document.querySelector('#status')?.dataset.error === 'true');
await popup.evaluate(() => window.scrollTo(0, 0));
await shot('30-error-preserves-results');


// Remaining outcome and failure surfaces.
await setScenario('unknown');
await loadPopup();
await scanNow();
await shot('31-unchecked');

await popup.evaluate(() => localStorage.clear());
await setScenario('unavailable');
await loadPopup();
await popup.waitForFunction(() => document.querySelector('#status')?.dataset.error === 'true');
await popup.waitForFunction(() => !document.querySelector('#scan')?.disabled && document.querySelector('#scan')?.textContent === 'Retry connection');
await shot('32-unavailable-error');

await popup.evaluate(() => localStorage.clear());
await setScenario('auth');
await loadPopup();
await popup.waitForFunction(() => document.querySelector('#status')?.dataset.error === 'true');
await popup.waitForFunction(() => !document.querySelector('#scan')?.disabled && document.querySelector('#scan')?.textContent === 'Retry connection');
await shot('33-sign-in-error');

await popup.evaluate(() => localStorage.clear());
await setScenario('huge');
await loadPopup();
await popup.getByRole('heading', { name: 'Playlist too large to scan', exact: true }).waitFor();
await shot('34-huge-playlist-error');

await popup.evaluate(() => localStorage.clear());
await setScenario('visual', visualTracks());
await loadPopup();
await apple.evaluate(() => { window.fixtureDelay = 250; });
await popup.locator('#scan').click();
await popup.waitForTimeout(80);
await popup.locator('#cancel').click();
await popup.waitForFunction(() => document.querySelector('#status-title')?.textContent === 'Scan cancelled');
await apple.evaluate(() => { window.fixtureDelay = 25; });
await shot('35-scan-cancelled');

await setScenario('visual', visualTracks());
await loadPopup();
await scanNow();
await popup.emulateMedia({ forcedColors: 'active' });
await shot('36-forced-colors');
await popup.emulateMedia({ forcedColors: 'none' });

await browser.close();
console.log(`Visual evidence written to ${outDir}`);
