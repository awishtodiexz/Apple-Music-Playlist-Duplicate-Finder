import assert from 'node:assert/strict';
import test from 'node:test';
import { findDuplicates } from '../src/duplicates';
import { appleMusicId, compareScans, comparisonText, csvFilename, exportLabels, formatDuration, formatGroupText, formatRelativeScanTime, formatResultsText, formatReviewPlan, formatScanTime, lookalikeIdentities, outcomeTitle, positionParts, scanOutcome, scanRemainingText, sortGroups, splitPositions, summarize, summaryLine, toCsv, visibleGroups } from '../src/results';
import type { DuplicateGroup } from '../src/types';

const group = (name: string, artist: string, positions: number[]): DuplicateGroup => ({
  identity: `catalog:${name}`,
  name,
  artist,
  positions,
  copies: positions.length,
  extraCopies: positions.length - 1,
});
const groups = [
  group('Zebra', 'Artist B', [1, 9]),
  group('Alpha', 'Artist C', [2, 3, 4]),
  group('Middle, Song', 'Artist A', [5, 6]),
];

test('rescan comparison tracks exact identities even when counts balance or positions and names change', () => {
  const before = [group('A', 'Artist', [1, 3, 8]), group('B', 'Artist', [2, 9])];
  const after = [{ ...group('Renamed A', 'Artist', [1, 4]), identity: 'catalog:A' }, group('C', 'Artist', [2, 5, 6])];
  const comparison = compareScans(before, after);
  assert.equal(comparison.extraDelta, 0);
  assert.equal(comparison.remaining, 3);
  assert.deepEqual(comparison.resolved.map(group => group.name), ['B']);
  assert.deepEqual(comparison.added.map(group => group.name), ['C']);
  assert.match(comparisonText(comparison), /count unchanged.*3 extra copies now/);
});

test('comparison describes fewer repeats, no repeats, and increasing duplicates', () => {
  const before = [group('A', 'Artist', [1, 3, 8])];
  const partial = compareScans(before, [group('A', 'Artist', [1, 3])]);
  assert.match(comparisonText(partial), /1 fewer extra copy · 1 extra copy now\.\nSame repeated songs as before\.$/);
  assert.match(comparisonText(compareScans(before, [])), /\n1 song no longer repeated\.$/);
  assert.equal(partial.resolved.length, 0);
  assert.match(comparisonText(compareScans(before, [])), /2 fewer extra copies · 0 extra copies now/);
  assert.match(comparisonText(compareScans([], before)), /2 more extra copies/);
});

test('rescan comparison preserves a repeat when its exact library ID gains or loses a catalog ID', () => {
  const scan = (catalogId: string | null) => findDuplicates([1, 2].map(position => ({
    position, name: 'Song', artist: 'Artist', catalogId, libraryId: 'i.same',
  })));
  const library = scan(null);
  const catalog = scan('123');
  assert.deepEqual([library.unidentified, catalog.unidentified], [0, 0]);
  assert.deepEqual([library.groups[0]?.identity, catalog.groups[0]?.identity], ['library:i.same', 'catalog:123']);
  const unchanged = { extraDelta: 0, remaining: 1, resolved: [], added: [] };
  assert.deepEqual(compareScans(library.groups, catalog.groups), unchanged);
  assert.deepEqual(compareScans(catalog.groups, library.groups), unchanged);
});

test('rescan comparison keeps exact identities ahead of transitions and never matches lookalikes', () => {
  const song = group('Same title', 'Same artist', [1, 2]);
  const library = { ...song, identity: 'library:i.same' };
  const catalog = { ...song, identity: 'catalog:123', libraryIds: ['i.same'] };
  const different = { ...catalog, identity: 'catalog:456' };
  const unrelated = { ...library, identity: 'library:i.different' };
  assert.deepEqual(compareScans([catalog], [different]).added, [different]);
  assert.deepEqual(compareScans([unrelated], [catalog]).resolved, [unrelated]);
  assert.deepEqual(compareScans([catalog, library], [catalog]).resolved, [library]);
});

test('ambiguous library-to-catalog transitions leave both sides unmatched', () => {
  const song = group('Song', 'Artist', [1, 2]);
  const firstLibrary = { ...song, identity: 'library:i.first' };
  const secondLibrary = { ...song, identity: 'library:i.second' };
  const combined = { ...song, identity: 'catalog:123', libraryIds: ['i.first', 'i.second'] };
  const merged = compareScans([firstLibrary, secondLibrary], [combined]);
  assert.deepEqual(merged.resolved, [firstLibrary, secondLibrary]);
  assert.deepEqual(merged.added, [combined]);
  const split = compareScans([combined], [firstLibrary, secondLibrary]);
  assert.deepEqual(split.resolved, [combined]);
  assert.deepEqual(split.added, [firstLibrary, secondLibrary]);
  const overlapping = [combined, { ...combined, identity: 'catalog:456', libraryIds: ['i.first'] }];
  assert.deepEqual(compareScans([firstLibrary], overlapping).added, overlapping);

  const catalogTracks = ['123', '123', '456', '456'].map((catalogId, index) => ({
    position: index + 1, name: 'Song', artist: 'Artist', catalogId, libraryId: 'i.first',
  }));
  const { groups: conflicting } = findDuplicates(catalogTracks);
  assert.deepEqual(conflicting.map(group => group.libraryIds), [undefined, undefined]);
  const comparison = compareScans([firstLibrary], conflicting);
  assert.deepEqual(comparison.resolved, [firstLibrary]);
  assert.deepEqual(comparison.added, conflicting);
});

test('filter matches song, artist, album and Apple Music ID case-insensitively and trims the query', () => {
  assert.deepEqual(visibleGroups(groups, '  alpha ', 'playlist').map(g => g.name), ['Alpha']);
  assert.deepEqual(visibleGroups(groups, 'artist a', 'playlist').map(g => g.name), ['Middle, Song']);
  assert.equal(visibleGroups(groups, '', 'playlist').length, 3);
  assert.equal(visibleGroups(groups, 'missing', 'playlist').length, 0);
  const enriched: DuplicateGroup[] = [
    { ...group('Numb', 'Linkin Park', [1, 2]), identity: 'catalog:987654', albumName: 'Meteora' },
    { ...group('Other', 'Band', [3, 4]), identity: 'library:i.XYZ99' },
  ];
  assert.deepEqual(visibleGroups(enriched, 'meteora', 'playlist').map(g => g.name), ['Numb']);
  assert.deepEqual(visibleGroups(enriched, '987654', 'playlist').map(g => g.name), ['Numb']);
  assert.deepEqual(visibleGroups(enriched, 'i.xyz99', 'playlist').map(g => g.name), ['Other']);
  assert.deepEqual(sortGroups(groups, 'bottom-up').map(g => g.name), ['Zebra', 'Middle, Song', 'Alpha']);
  assert.deepEqual(groups.map(g => g.name), ['Zebra', 'Alpha', 'Middle, Song']);
});

test('sorting supports playlist order, bottom-up review, copy count, song, and artist modes without mutating the scan', () => {
  assert.deepEqual(visibleGroups(groups, '', 'playlist').map(g => g.name), ['Zebra', 'Alpha', 'Middle, Song']);
  assert.deepEqual(visibleGroups(groups, '', 'bottom-up').map(g => g.name), ['Zebra', 'Middle, Song', 'Alpha']);
  assert.deepEqual(visibleGroups(groups, '', 'copies').map(g => g.name), ['Alpha', 'Zebra', 'Middle, Song']);
  assert.deepEqual(visibleGroups(groups, '', 'song').map(g => g.name), ['Alpha', 'Middle, Song', 'Zebra']);
  assert.deepEqual(visibleGroups(groups, '', 'artist').map(g => g.name), ['Middle, Song', 'Zebra', 'Alpha']);
  assert.deepEqual(visibleGroups(groups, 'artist', 'song').map(g => g.name), ['Alpha', 'Middle, Song', 'Zebra']);
  assert.deepEqual(groups.map(g => g.name), ['Zebra', 'Alpha', 'Middle, Song']);
});

test('the minimum-copies filter drops smaller groups and keeps the rest', () => {
  assert.equal(visibleGroups(groups, '', 'playlist', 2).length, 3);
  assert.deepEqual(visibleGroups(groups, '', 'playlist', 3).map(g => g.name), ['Alpha']);
  assert.equal(visibleGroups(groups, '', 'playlist', 9).length, 0);
  // Nonsense thresholds fall back to "every duplicate".
  assert.equal(visibleGroups(groups, '', 'playlist', Number.NaN).length, 3);
});

test('the first position is listed apart from every later one', () => {
  assert.deepEqual(splitPositions(group('Alpha', 'Artist C', [2, 3, 4])), { first: 2, later: [3, 4] });
  assert.deepEqual(splitPositions(group('Pair', 'A', [7, 9])), { first: 7, later: [9] });
  const split = splitPositions(groups[1]!);
  assert.equal(split.later.length, groups[1]!.extraCopies);
});

test('first occurrence and extra positions are separate, with unbroken separators', () => {
  const parts = positionParts(group('Numb', 'Linkin Park', [1, 101, 245]));
  assert.equal(parts.first, '#1');
  assert.equal(parts.later, '#101\u00A0· #245');
  // Every separator is glued to the position before it, so only a space can break a line.
  assert.doesNotMatch(parts.later, / ·/);
  assert.equal(positionParts(group('Pair', 'A', [1, 2000])).later, '#2,000');
});

test('a long position list is capped and says how many it left out', () => {
  const many = group('Loop', 'A', Array.from({ length: 6000 }, (_, index) => index + 1));
  const parts = positionParts(many, 50);
  assert.equal(parts.first, '#1');
  assert.equal(parts.later.split('#').length - 1, 49);
  assert.ok(parts.later.endsWith('+5,950\u00A0more'));
  assert.ok(positionParts(many).later.endsWith('#6,000'));
});

test('rows that share a name and artist are flagged, and only those', () => {
  const rows = [
    { ...group('Numb', 'Linkin Park', [1, 2]), identity: 'catalog:1000' },
    { ...group('Other', 'Linkin Park', [3, 4]), identity: 'catalog:1001' },
    { ...group(' numb ', 'LINKIN PARK', [5, 6]), identity: 'catalog:1100' },
  ];
  assert.deepEqual([...lookalikeIdentities(rows)], ['catalog:1000', 'catalog:1100']);
  assert.equal(lookalikeIdentities(groups).size, 0);
  assert.equal(appleMusicId(rows[2]!), '1100');
  assert.equal(appleMusicId({ identity: 'library:i.ABC' }), 'i.ABC');
});

test('lookalike keys cannot collide through NUL separators', () => {
  const first = { ...group('A\u0000B', 'C', [1, 2]), identity: 'catalog:first' };
  const second = { ...group('A', 'B\u0000C', [3, 4]), identity: 'catalog:second' };
  assert.equal(lookalikeIdentities([first, second]).size, 0);
  const matching = { ...group('A\u0000B', 'C', [5, 6]), identity: 'catalog:matching' };
  assert.deepEqual([...lookalikeIdentities([first, second, matching])].sort(), ['catalog:first', 'catalog:matching']);
});

test('grouping 25,000 same-name songs is linear and keeps every identity', () => {
  const shared = Array.from({ length: 25_000 }, (_, index) => ({
    ...group('Same Song', 'Same Artist', [index + 1]),
    identity: `catalog:${index}`,
  }));
  const started = performance.now();
  const lookalikes = lookalikeIdentities(shared);
  const elapsed = performance.now() - started;
  assert.equal(lookalikes.size, 25_000);
  assert.ok(lookalikes.has('catalog:0') && lookalikes.has('catalog:24999'));
  assert.ok(elapsed < 500, `grouping 25,000 rows took ${elapsed.toFixed(1)} ms`);

  const distinct = Array.from({ length: 25_000 }, (_, index) =>
    group(`Song ${index}`, `Artist ${index}`, [index + 1]));
  assert.equal(lookalikeIdentities(distinct).size, 0);
});

test('export labels name the filtered count and what they export', () => {
  assert.deepEqual(exportLabels(1200, false), {
    copy: 'Copy summary (1,200)', copyName: 'Copy summary (1,200) of all repeated songs',
    csv: 'Download CSV (1,200)', csvName: 'Download CSV (1,200) of all repeated songs',
    copied: 'Copied all 1,200 songs.', downloaded: 'Downloaded all 1,200 songs as CSV.',
  });
  const filtered = exportLabels(3, true);
  assert.equal(filtered.copy, 'Copy summary (3)');
  assert.equal(filtered.copyName, 'Copy summary (3) of matching repeated songs');
  assert.equal(filtered.csv, 'Download CSV (3)');
  assert.equal(filtered.csvName, 'Download CSV (3) of matching repeated songs');
  assert.equal(filtered.copied, 'Copied 3 matching songs.');
  assert.equal(exportLabels(1, true).downloaded, 'Downloaded 1 matching song as CSV.');
  // Each visible label stays inside its accessible name.
  for (const labels of [exportLabels(1200, false), filtered]) {
    assert.ok(labels.copyName.startsWith(labels.copy));
    assert.ok(labels.csvName.includes(labels.csv));
  }
});

test('single-group copy text carries the song, positions and displayed evidence', () => {
  const detailed = { ...groups[1]!, albumName: 'Album C', durationMs: 187000 };
  assert.equal(formatGroupText(detailed), 'Alpha — Artist C\n3 copies · positions 2, 3, 4\nApple Music ID: Alpha\nAlbum: Album C\nDuration: 3:07');
  assert.equal(formatGroupText(groups[1]!), 'Alpha — Artist C\n3 copies · positions 2, 3, 4\nApple Music ID: Alpha');
});

test('summary counts groups, extra copies, and unidentified songs', () => {
  const summary = summarize(10, groups, 2);
  assert.deepEqual(summary, { scanned: 10, groups: 3, extraCopies: 4, unidentified: 2 });
  assert.equal(summaryLine(summary), '10 songs checked · 3 repeated songs · 4 extra copies\n2 songs were skipped, so some repeats may be missing.');
  assert.equal(summaryLine(summarize(1, [group('One', 'A', [1, 2])], 0)), '1 song checked · 1 repeated song · 1 extra copy');
});

test('a playlist with no songs says so instead of claiming a check', () => {
  const summary = summarize(0, [], 0);
  assert.equal(scanOutcome(summary), 'empty');
  assert.equal(outcomeTitle.empty, 'This playlist is empty');
  assert.equal(summaryLine(summary), 'There are no songs to check.');
});

test('songs without Apple Music IDs are not reported as repeat-free', () => {
  const one = summarize(1, [], 1);
  assert.equal(scanOutcome(one), 'unchecked');
  assert.equal(outcomeTitle.unchecked, 'Nothing could be checked');
  assert.equal(summaryLine(one), '1 song had no Apple Music ID, so repeats could not be checked.');
  const many = summarize(245, [], 245);
  assert.equal(scanOutcome(many), 'unchecked');
  assert.equal(summaryLine(many), '245 songs had no Apple Music ID, so repeats could not be checked.');
  assert.doesNotMatch(summaryLine(many), /no repeats|No duplicate/);
});

test('a clean scan reports the songs checked and how many lacked an ID', () => {
  const clean = summarize(245, [], 0);
  assert.equal(scanOutcome(clean), 'clean');
  assert.equal(outcomeTitle.clean, 'No duplicate songs');
  assert.equal(summaryLine(clean), '245 songs checked · no repeats found');
  assert.equal(summaryLine(summarize(1, [], 0)), '1 song checked · no repeats found');
  assert.equal(summaryLine(summarize(245, [], 1)),
    '245 songs checked · no repeats found\n1 song had no Apple Music ID and was skipped.');
  assert.equal(summaryLine(summarize(245, [], 3)),
    '245 songs checked · no repeats found\n3 songs had no Apple Music ID and were skipped.');
});

test('a scan with repeats reports the title and plural counts', () => {
  const summary = summarize(245, groups, 0);
  assert.equal(scanOutcome(summary), 'duplicates');
  assert.equal(outcomeTitle.duplicates, 'Scan complete');
  assert.equal(summaryLine(summary), '245 songs checked · 3 repeated songs · 4 extra copies');
  assert.equal(summaryLine(summarize(1000, [group('One', 'A', [1, 2])], 0)),
    '1,000 songs checked · 1 repeated song · 1 extra copy');
});


test('durations and read-only review plans describe reference and later positions', () => {
  assert.equal(formatDuration(187000), '3:07');
  assert.equal(formatDuration(59000), '0:59');
  assert.equal(formatDuration(3_600_000), '1:00:00');
  assert.equal(formatDuration(3_903_000), '1:05:03');
  const planned = [{ ...group('Alpha', 'Artist C', [2, 3, 4]), albumName: 'Album', durationMs: 187000 }];
  const plan = formatReviewPlan('My playlist', planned, new Date('2026-11-08T15:30:00').getTime());
  assert.match(plan, /Review summary — My playlist/);
  assert.match(plan, /Scanned /);
  assert.match(plan, /read-only/);
  assert.match(plan, /scan-time positions/);
  assert.match(plan, /highest position number first/);
  assert.match(plan, /scan again before using the remaining positions/);
  assert.match(plan, /Reference: #2/);
  assert.match(plan, /Later copies to review: #3 #4/);
  assert.match(plan, /Apple Music ID: Alpha/);
  assert.match(plan, /Album: Album/);
  assert.match(plan, /Duration: 3:07/);
});

test('copy text keeps the skipped-song warning when repeats exist', () => {
  const summary = summarize(245, groups, 1);
  assert.equal(summaryLine(summary),
    '245 songs checked · 3 repeated songs · 4 extra copies\n1 song was skipped, so some repeats may be missing.');
  assert.equal(summaryLine(summarize(245, groups, 3)),
    '245 songs checked · 3 repeated songs · 4 extra copies\n3 songs were skipped, so some repeats may be missing.');
  assert.match(formatResultsText('My playlist', groups, summary, ''), /1 song was skipped, so some repeats may be missing\./);
});

test('copy text includes all positions and scan notes', () => {
  const text = formatResultsText('My playlist', groups, summarize(10, groups, 0), 'No modification marker.');
  assert.match(text, /Apple Music Playlist Duplicate Finder — My playlist/);
  assert.match(text, /Zebra — Artist B — 2 copies — positions 1, 9 — Apple Music ID Zebra/);
  assert.match(text, /No modification marker\./);
});

test('CSV escapes commas, quotes, newlines, and formula triggers', () => {
  const rows = [
    { ...group('A, "B"', 'Line\nBreak', [1, 2]), identity: 'catalog:100', albumName: 'Album, One', durationMs: 187000 },
    { ...group('=HYPERLINK("x")', '@artist', [3, 4]), identity: 'catalog:101' },
  ];
  const csv = toCsv(rows);
  assert.equal(csv, 'Song,Artist,Copies,Extra copies,Positions,Apple Music ID,Album,Duration\r\n' +
    '"A, ""B""","Line\nBreak",2,1,1 2,100,"Album, One",3:07\r\n' +
    '"\'=HYPERLINK(""x"")",\'@artist,2,1,3 4,101,,\r\n');
});

test('CSV filenames are stable and filesystem-safe', () => {
  assert.equal(csvFilename('My / playlist: 2026', new Date('2026-11-08T00:00:00Z')),
    'apple-music-duplicates-My-playlist-2026-2026-11-08.csv');
  assert.equal(csvFilename('', new Date('2026-11-08T00:00:00Z')),
    'apple-music-duplicates-playlist-2026-11-08.csv');
});

test('CSV filenames preserve Unicode playlist names without splitting symbols', () => {
  assert.equal(csvFilename('日本語 🎧 playlist', new Date('2026-11-08T00:00:00Z')),
    'apple-music-duplicates-日本語-🎧-playlist-2026-11-08.csv');
});

test('CSV filenames use the scan date in the user’s local calendar', () => {
  assert.match(csvFilename('Local date', new Date(2026, 10, 8, 23, 30)), /-2026-11-08\.csv$/);
});

test('long playlist names are truncated before the date suffix', () => {
  assert.equal(csvFilename('A'.repeat(100), new Date('2026-11-08T00:00:00Z')),
    `apple-music-duplicates-${'A'.repeat(60)}-2026-11-08.csv`);
});

test('CSV filenames truncate at grapheme boundaries and preserve emoji sequences', () => {
  const date = new Date('2026-11-08T00:00:00Z');
  assert.equal(csvFilename(`${'A'.repeat(59)}e\u0301`, date),
    `apple-music-duplicates-${'A'.repeat(59)}e\u0301-2026-11-08.csv`);
  assert.equal(csvFilename('Flag 🇺🇸 playlist', date),
    'apple-music-duplicates-Flag-🇺🇸-playlist-2026-11-08.csv');
  assert.equal(csvFilename('Heart ❤️ playlist', date),
    'apple-music-duplicates-Heart-❤️-playlist-2026-11-08.csv');
  const family = '👨‍👩‍👧‍👦';
  assert.equal(csvFilename(`${'A'.repeat(59)}${family}B`, date),
    `apple-music-duplicates-${'A'.repeat(59)}${family}-2026-11-08.csv`);
});

test('CSV filenames cap UTF-8 bytes within the 255-byte filename limit', () => {
  const filename = csvFilename('🎧'.repeat(60), new Date('2026-11-08T00:00:00Z'));
  assert.ok(Buffer.byteLength(filename, 'utf8') <= 255, `${Buffer.byteLength(filename, 'utf8')} bytes`);
  assert.equal(filename, `apple-music-duplicates-${'🎧'.repeat(54)}-2026-11-08.csv`);
  const farFuture = csvFilename('e' + '\u0301'.repeat(108), new Date(8_640_000_000_000_000));
  assert.ok(Buffer.byteLength(farFuture, 'utf8') <= 255, `${Buffer.byteLength(farFuture, 'utf8')} bytes`);
});


test('scanRemainingText waits for a stable rate and then estimates remaining time', () => {
  assert.equal(scanRemainingText(4, 100, 10_000), '');
  assert.equal(scanRemainingText(20, 100, 1_000), '');
  assert.equal(scanRemainingText(20, 100, 4_000), '~16s left');
  assert.equal(scanRemainingText(100, 100, 10_000), '');
  assert.equal(scanRemainingText(20, null, 10_000), '');
  assert.equal(scanRemainingText(200, 1000, 20_000), '~1m 20s left');
});

test('relative scan time emphasizes freshness and falls back to the exact date', () => {
  const now = 1_800_000_000_000;
  assert.equal(formatRelativeScanTime(now - 20_000, now), 'just now');
  assert.equal(formatRelativeScanTime(now - 5 * 60_000, now), '5 min ago');
  assert.equal(formatRelativeScanTime(now - 2 * 3_600_000, now), '2 hr ago');
  const old = now - 2 * 86_400_000;
  assert.equal(formatRelativeScanTime(old, now), formatScanTime(old));
});
