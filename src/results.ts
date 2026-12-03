import type { DuplicateGroup } from './types';

export type SortMode = 'playlist' | 'bottom-up' | 'copies' | 'song' | 'artist';

export interface ResultSummary {
  scanned: number;
  groups: number;
  extraCopies: number;
  unidentified: number;
}

export function summarize(scanned: number, groups: readonly DuplicateGroup[], unidentified: number): ResultSummary {
  return {
    scanned,
    groups: groups.length,
    extraCopies: groups.reduce((sum, group) => sum + group.extraCopies, 0),
    unidentified,
  };
}

// Shared collator: String#localeCompare resolves collation per comparison, which
// adds major overhead across O(n log n) comparisons on large duplicate lists.
const textCollator = new Intl.Collator();

export function sortGroups(groups: readonly DuplicateGroup[], mode: SortMode): DuplicateGroup[] {
  return sortInPlace([...groups], mode);
}

function sortInPlace(groups: DuplicateGroup[], mode: SortMode): DuplicateGroup[] {
  switch (mode) {
    case 'bottom-up': {
      const lastPosition = (group: DuplicateGroup): number => group.positions[group.positions.length - 1] ?? 0;
      groups.sort((a, b) => lastPosition(b) - lastPosition(a) || a.positions[0]! - b.positions[0]!);
      break;
    }
    case 'copies':
      groups.sort((a, b) => b.copies - a.copies || a.positions[0]! - b.positions[0]!);
      break;
    case 'song':
      groups.sort((a, b) => textCollator.compare(a.name, b.name) || textCollator.compare(a.artist, b.artist));
      break;
    case 'artist':
      groups.sort((a, b) => textCollator.compare(a.artist, b.artist) || textCollator.compare(a.name, b.name));
      break;
    case 'playlist':
      break;
  }
  return groups;
}

export function visibleGroups(groups: readonly DuplicateGroup[], query: string, mode: SortMode,
  minCopies = 2): DuplicateGroup[] {
  const needle = query.trim().toLowerCase();
  const copiesRequired = Number.isFinite(minCopies) && minCopies > 2 ? minCopies : null;
  const visible = groups.filter(group => (copiesRequired === null || group.copies >= copiesRequired) &&
    (!needle || group.name.toLowerCase().includes(needle) || group.artist.toLowerCase().includes(needle) ||
      (group.albumName != null && group.albumName.toLowerCase().includes(needle)) ||
      appleMusicId(group).toLowerCase().includes(needle)));
  return sortInPlace(visible, mode);
}

/**
 * The first position a song appears at, and every later position. Rows, copy feedback
 * and exports all read it here. Nothing is suggested for removal: this only describes.
 */
export function splitPositions(group: Pick<DuplicateGroup, 'positions'>): { first: number; later: number[] } {
  const [first = 0, ...later] = group.positions;
  return { first, later };
}

function matchCatalogTransitions(groups: readonly DuplicateGroup[], catalogSide: Set<string>, librarySide: Set<string>): void {
  const pairs = new Map<string, string>();
  const seen = new Set<string>();
  for (const group of groups) {
    if (!group.libraryIds || !catalogSide.has(group.identity)) continue;
    const candidates = group.libraryIds.map(id => `library:${id}`).filter(id => librarySide.has(id));
    for (const id of candidates) {
      if (seen.has(id)) pairs.delete(id);
      else if (candidates.length === 1) pairs.set(id, group.identity);
      seen.add(id);
    }
  }
  for (const [libraryId, catalogId] of pairs) {
    librarySide.delete(libraryId);
    catalogSide.delete(catalogId);
  }
}

export function compareScans(previous: readonly DuplicateGroup[], current: readonly DuplicateGroup[]) {
  const before = new Set(previous.map(group => group.identity));
  const after = new Set(current.map(group => group.identity));
  const resolved = new Set([...before].filter(id => !after.has(id)));
  const added = new Set([...after].filter(id => !before.has(id)));
  matchCatalogTransitions(current, added, resolved);
  matchCatalogTransitions(previous, resolved, added);
  const extras = (rows: readonly DuplicateGroup[]) => rows.reduce((sum, group) => sum + group.extraCopies, 0);
  return {
    extraDelta: extras(current) - extras(previous),
    remaining: extras(current),
    resolved: previous.filter(group => resolved.has(group.identity)),
    added: current.filter(group => added.has(group.identity)),
  };
}

export function comparisonText(comparison: ReturnType<typeof compareScans>): string {
  const { extraDelta, remaining, resolved, added } = comparison;
  const change = extraDelta === 0 ? 'Extra-copy count unchanged' :
    `${Math.abs(extraDelta).toLocaleString()} ${extraDelta < 0 ? 'fewer' : 'more'} ${Math.abs(extraDelta) === 1 ? 'extra copy' : 'extra copies'}`;
  const songChanges = [
    resolved.length > 0 ? `${plural(resolved.length, 'song')} no longer repeated` : '',
    added.length > 0 ? plural(added.length, 'new repeated song') : '',
  ].filter(Boolean);
  return `${change} · ${plural(remaining, 'extra copy', 'extra copies')} now.\n` +
    (songChanges.length > 0 ? `${songChanges.join(' · ')}.` : 'Same repeated songs as before.');
}

// One formatter: toLocaleString builds a new one per call, which dominates drawing 1,200 rows.
const numberFormat = new Intl.NumberFormat();
const nbsp = '\u00A0';

/**
 * A row's extra positions as "#101 · #245". Each separator is glued to the position
 * before it with a no-break space, so a wrapped line can end with "·" but never start
 * with one. `limit` caps how many positions are written; the rest become a "+N more" token.
 */
export function positionParts(group: Pick<DuplicateGroup, 'positions'>, limit = Infinity): { first: string; later: string } {
  const first = group.positions[0] ?? 0;
  const shown = group.positions.slice(1, Math.max(1, limit));
  const hidden = group.positions.length - 1 - shown.length;
  const tokens = shown.map(position => `#${numberFormat.format(position)}`);
  if (hidden > 0) tokens.push(`+${numberFormat.format(hidden)}${nbsp}more`);
  const joined = tokens.map((token, index) => index < tokens.length - 1 ? `${token}${nbsp}·` : token);
  return { first: `#${numberFormat.format(first)}`, later: joined.join(' ') };
}

export const lookalikeKey = (group: Pick<DuplicateGroup, 'name' | 'artist'>): string => {
  const name = group.name.trim().toLowerCase();
  return `${name.length}:${name}:${group.artist.trim().toLowerCase()}`;
};

/**
 * Identities of rows whose name and artist match another row. Groups are keyed by Apple Music
 * ID, so two such rows are different Apple Music songs (another version or release) that happen
 * to share a title; nothing else in the scan data tells them apart.
 */
export function lookalikeIdentities(groups: readonly DuplicateGroup[]): Set<string> {
  const firstByKey = new Map<string, DuplicateGroup | null>();
  const lookalikes = new Set<string>();
  for (const group of groups) {
    const key = lookalikeKey(group);
    const first = firstByKey.get(key);
    if (first === undefined) {
      firstByKey.set(key, group);
      continue;
    }
    if (first !== null) {
      lookalikes.add(first.identity);
      firstByKey.set(key, null);
    }
    lookalikes.add(group.identity);
  }
  return lookalikes;
}

/** The Apple Music ID a group was matched on, without the catalog/library prefix. */
export function appleMusicId(group: Pick<DuplicateGroup, 'identity'>): string {
  return group.identity.replace(/^(?:catalog|library):/, '');
}

interface ExportLabels {
  copy: string;
  copyName: string;
  csv: string;
  csvName: string;
  copied: string;
  downloaded: string;
}

/**
 * What Copy and CSV export, with the count. They export every song matching the current
 * filters, which is more than the rows drawn so far, so the count is the filtered total.
 */
export function exportLabels(count: number, filtered: boolean): ExportLabels {
  const n = count.toLocaleString();
  const songs = count === 1 ? 'song' : 'songs';
  if (count === 0) {
    return { copy: 'Copy summary', copyName: 'Copy repeated-song summary', csv: 'Download CSV', csvName: 'Download repeated songs as CSV',
      copied: '', downloaded: '' };
  }
  return {
    copy: `Copy summary (${n})`,
    copyName: `Copy summary (${n}) of ${filtered ? 'matching' : 'all'} repeated ${songs}`,
    csv: `Download CSV (${n})`,
    csvName: `Download CSV (${n}) of ${filtered ? 'matching' : 'all'} repeated songs`,
    copied: filtered ? `Copied ${n} matching ${songs}.` : `Copied all ${n} ${songs}.`,
    downloaded: filtered ? `Downloaded ${n} matching ${songs} as CSV.` : `Downloaded all ${n} ${songs} as CSV.`,
  };
}

type ScanOutcome = 'empty' | 'unchecked' | 'clean' | 'duplicates';

export function scanOutcome(summary: ResultSummary): ScanOutcome {
  if (summary.scanned === 0) return 'empty';
  if (summary.groups > 0) return 'duplicates';
  // Without any Apple Music IDs, "no repeats" would claim a check that never ran.
  return summary.unidentified === summary.scanned ? 'unchecked' : 'clean';
}

/** Stable scan rates earn a rough remaining-time estimate; early or nearly complete scans stay quiet. */
export function scanRemainingText(retrieved: number, total: number | null, elapsedMs: number): string {
  if (total === null || total <= retrieved || retrieved < 10 || elapsedMs < 3_000) return '';
  if (retrieved / total < .05) return '';
  const remainingMs = (total - retrieved) / (retrieved / elapsedMs);
  if (!Number.isFinite(remainingMs) || remainingMs < 1_000) return '';
  const seconds = Math.ceil(remainingMs / 1000);
  if (seconds < 60) return `~${seconds}s left`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `~${minutes}m${remainder ? ` ${remainder}s` : ''} left`;
}

export const outcomeTitle: Record<ScanOutcome, string> = {
  empty: 'This playlist is empty',
  unchecked: 'Nothing could be checked',
  clean: 'No duplicate songs',
  duplicates: 'Scan complete',
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

export function summaryLine(summary: ResultSummary): string {
  switch (scanOutcome(summary)) {
    case 'empty':
      return 'There are no songs to check.';
    case 'unchecked':
      return `${plural(summary.scanned, 'song')} had no Apple Music ID, so repeats could not be checked.`;
    case 'clean': {
      const checked = `${plural(summary.scanned, 'song')} checked · no repeats found`;
      if (summary.unidentified === 0) return checked;
      return `${checked}\n${plural(summary.unidentified, 'song')} had no Apple Music ID and ` +
        `${summary.unidentified === 1 ? 'was' : 'were'} skipped.`;
    }
    case 'duplicates': {
      const checked = `${plural(summary.scanned, 'song')} checked · ${plural(summary.groups, 'repeated song')} · ` +
        plural(summary.extraCopies, 'extra copy', 'extra copies');
      if (summary.unidentified === 0) return checked;
      return `${checked}\n${plural(summary.unidentified, 'song')} ${summary.unidentified === 1 ? 'was' : 'were'} skipped, ` +
        'so some repeats may be missing.';
    }
  }
}

/** One song for lists and copy text; a missing artist leaves no dangling separator. */
export function songLabel(group: Pick<DuplicateGroup, 'name' | 'artist'>): string {
  const artist = group.artist.trim();
  return artist ? `${group.name} — ${artist}` : group.name;
}

export function formatResultsText(playlistName: string, groups: readonly DuplicateGroup[],
  summary: ResultSummary, notes: string, scope?: string): string {
  const lines = [
    `Apple Music Playlist Duplicate Finder — ${playlistName}`,
    summaryLine(summary),
  ];
  if (scope) lines.push(scope);
  if (notes.trim()) lines.push('', notes.trim());
  lines.push('');
  for (const group of groups) {
    lines.push(`${songLabel(group)} — ${group.copies.toLocaleString()} ${group.copies === 1 ? 'copy' : 'copies'} ` +
      `— positions ${group.positions.join(', ')} — Apple Music ID ${appleMusicId(group)}`);
  }
  return lines.join('\n');
}

function evidenceLines(group: DuplicateGroup): string[] {
  const lines = [`Apple Music ID: ${appleMusicId(group)}`];
  if (group.albumName) lines.push(`Album: ${group.albumName}`);
  if (group.durationMs != null) lines.push(`Duration: ${formatDuration(group.durationMs)}`);
  return lines;
}

/** A single group, for the per-song copy button. */
export function formatGroupText(group: DuplicateGroup): string {
  const copies = `${group.copies.toLocaleString()} ${group.copies === 1 ? 'copy' : 'copies'}`;
  return [
    songLabel(group),
    `${copies} · positions ${group.positions.join(', ')}`,
    ...evidenceLines(group),
  ].join('\n');
}

export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.round(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatScanTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString([], {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

/** Freshness-first scan time; the exact date remains available beside it or as a tooltip. */
export function formatRelativeScanTime(timestamp: number, now = Date.now()): string {
  const elapsed = now - timestamp;
  if (!Number.isFinite(elapsed) || elapsed < 0) return formatScanTime(timestamp);
  if (elapsed < 60_000) return 'just now';
  const minutes = Math.floor(elapsed / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  return formatScanTime(timestamp);
}

/** A read-only manual cleanup plan: positions to review in Apple Music, never an action here. */
export function formatReviewPlan(playlistName: string, groups: readonly DuplicateGroup[], scannedAt: number): string {
  const bottomUp = groups.flatMap(group => group.positions.slice(1)).sort((a, b) => b - a);
  const lines = [
    `Review summary — ${playlistName}`,
    `Scanned ${formatScanTime(scannedAt)}.`,
    'Exact duplicate copies are the same Apple Music song. The earliest position is the reference copy; keeping it preserves the original playlist order.',
    'This extension is read-only. In Apple Music, review and remove only the later positions you choose.',
    'Positions are scan-time positions. Removing a song moves every song below it up one position. If you remove copies, use one bottom-up pass: highest position number first, across the whole playlist. If you edit in any other order, scan again before using the remaining positions.',
    '',
    `Bottom-up positions: ${bottomUp.map(position => `#${numberFormat.format(position)}`).join(' ')}`,
    '',
  ];
  for (const group of groups) {
    const { first, later } = splitPositions(group);
    lines.push(`${songLabel(group)}`, `Reference: #${numberFormat.format(first)}`, `Later copies to review: ${later.map(position => `#${numberFormat.format(position)}`).join(' ')}`,
      ...evidenceLines(group), '');
  }
  return lines.join('\n').trimEnd();
}

// Spreadsheet programs may trim or ignore leading whitespace, control and format
// characters before deciding whether a cell is a formula, so checking only byte
// zero is not enough. The apostrophe is visible text, not a secret.
const leadingInvisible = /^[\s\p{Cc}\p{Cf}]+/u;
const formulaTrigger = /^[=+\-@\t\r\n\u2212\uff0b\uff0d\uff1d\uff20]/;

function csvField(value: string): string {
  const firstVisible = value.replace(leadingInvisible, '');
  const safe = formulaTrigger.test(value) || formulaTrigger.test(firstVisible) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(groups: readonly DuplicateGroup[]): string {
  const rows = ['Song,Artist,Copies,Extra copies,Positions,Apple Music ID,Album,Duration'];
  for (const group of groups) {
    rows.push(`${csvField(group.name)},${csvField(group.artist)},${group.copies},${group.extraCopies},${group.positions.join(' ')},` +
      `${csvField(appleMusicId(group))},${csvField(group.albumName ?? '')},${group.durationMs != null ? formatDuration(group.durationMs) : ''}`);
  }
  return rows.join('\r\n') + '\r\n';
}

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const utf8Encoder = new TextEncoder();

export function csvFilename(playlistName: string, scannedAt: Date = new Date()): string {
  const pad = (part: number): string => String(part).padStart(2, '0');
  const date = `${scannedAt.getFullYear()}-${pad(scannedAt.getMonth() + 1)}-${pad(scannedAt.getDate())}`;
  const baseByteLimit = 255 - utf8Encoder.encode(`apple-music-duplicates--${date}.csv`).length;
  const unicodeSafe = playlistName.replace(/[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{Regional_Indicator}\u200d\ufe0f._-]+/gu, '-').replace(/^-+|-+$/g, '');
  let base = '';
  let baseBytes = 0;
  let clusters = 0;
  for (const { segment } of graphemeSegmenter.segment(unicodeSafe)) {
    if (clusters >= 60) break;
    const bytes = utf8Encoder.encode(segment).length;
    if (baseBytes + bytes > baseByteLimit) break;
    base += segment;
    baseBytes += bytes;
    clusters += 1;
  }
  const truncated = base.replace(/-+$/g, '') || 'playlist';
  return `apple-music-duplicates-${truncated}-${date}.csv`;
}
