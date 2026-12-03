import type { DuplicateGroup, Track } from './types';

interface DuplicateResult {
  groups: DuplicateGroup[];
  extraCopies: number;
  unidentified: number;
}

/** O(n), exact identifiers only. Map insertion order preserves first appearance. */
export function findDuplicates(tracks: readonly Track[]): DuplicateResult {
  // Resolve partial metadata across the full scan before grouping. null marks a
  // conflicting mapping, which must never connect different catalog recordings.
  const libraryToCatalog = new Map<string, string | null>();
  for (const track of tracks) {
    if (!track.libraryId || !track.catalogId) continue;
    const mapped = libraryToCatalog.get(track.libraryId);
    if (mapped === undefined) {
      libraryToCatalog.set(track.libraryId, track.catalogId);
    } else if (mapped !== track.catalogId) {
      libraryToCatalog.set(track.libraryId, null);
    }
  }
  interface Candidate extends Omit<DuplicateGroup, 'positions'> {
    positions: number | number[];
  }
  const byIdentity = new Map<string, Candidate>();
  let unidentified = 0;
  for (const track of tracks) {
    const mapping = track.libraryId ? libraryToCatalog.get(track.libraryId) : undefined;
    const catalogId = track.catalogId || mapping;
    const identity = catalogId ? `catalog:${catalogId}` :
      track.libraryId && mapping !== null ? `library:${track.libraryId}` : null;
    if (!identity) { unidentified++; continue; }
    const group = byIdentity.get(identity);
    if (group) {
      if (Array.isArray(group.positions)) group.positions.push(track.position);
      else group.positions = [group.positions, track.position];
      group.copies++;
      group.extraCopies++;
      if (group.name === 'Unknown song' && track.name !== 'Unknown song') group.name = track.name;
      if (group.artist === 'Unknown artist' && track.artist !== 'Unknown artist') group.artist = track.artist;
      if (group.albumName == null && track.albumName != null) group.albumName = track.albumName;
      if (group.durationMs == null && track.durationMs != null) group.durationMs = track.durationMs;
      if (group.artworkColor == null && track.artworkColor != null) group.artworkColor = track.artworkColor;
    } else {
      byIdentity.set(identity, {
        identity, name: track.name, artist: track.artist,
        positions: track.position, copies: 1, extraCopies: 0,
        ...(track.albumName != null ? { albumName: track.albumName } : {}),
        ...(track.durationMs != null ? { durationMs: track.durationMs } : {}),
        ...(track.artworkColor != null ? { artworkColor: track.artworkColor } : {}),
      });
    }
  }
  const groups: DuplicateGroup[] = [];
  let extraCopies = 0;
  for (const group of byIdentity.values()) {
    if (!Array.isArray(group.positions)) continue;
    groups.push(group as DuplicateGroup);
    extraCopies += group.extraCopies;
  }
  for (const [libraryId, catalogId] of libraryToCatalog) {
    if (!catalogId) continue;
    const group = byIdentity.get(`catalog:${catalogId}`);
    if (group && Array.isArray(group.positions)) (group.libraryIds ??= []).push(libraryId);
  }
  return { groups, extraCopies, unidentified };
}
