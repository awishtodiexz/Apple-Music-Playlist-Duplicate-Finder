# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Everyday playlist editors: people who notice repeated songs while maintaining an Apple Music playlist and want a clear, low-risk way to understand what repeated and where. The interface must also remain efficient for large libraries because playlists can contain thousands of tracks.

## Product Purpose

Apple Music Playlist Duplicate Finder scans the current Apple Music playlist and shows exact duplicate songs with their playlist positions. It helps people review repeats with confidence before they clean up the playlist themselves in Apple Music. Success means the user immediately understands what repeated, why it is considered a duplicate, where each copy appears, and what safe next step is available.

## Positioning

The product is a local, read-only Apple Music utility. It matches by Apple Music ID rather than title, uses the Apple Music session already open in the browser tab, and never sends library data to a server or changes the playlist. Its promise is premium polish without sacrificing exactness, privacy, or library integrity.

## Operating Context

The extension runs as a Manifest V3 Chrome or Edge popup on music.apple.com. Scans usually run in a separate window so users can return to Apple Music while the scan continues. Users may restore a previous scan, rescan after editing in Apple Music, search and sort large result sets, copy results, or export CSV for manual cleanup.

## Capabilities and Constraints

- Read-only is a hard boundary: the extension must never edit, reorder, delete, or otherwise mutate Apple Music data.
- Exact duplicates are matched only by usable Apple Music IDs. Titles are never used as the matching key.
- Entries without usable IDs are skipped and counted; identification and freshness warnings must remain visible.
- Failed, cancelled, over-limit, or inconsistent scans must never show partial results.
- Scans are capped at ten minutes, 50,000 entries, 2,000 pages, and 16 million characters of metadata.
- The extension uses only `activeTab` and `scripting`; no host permissions, backend, analytics, telemetry, remote assets, or server communication.
- The last completed scan, theme preference, and scan-window preference are stored locally.
- Light and dark themes, keyboard access, and a toolbar badge with duplicate count are existing product behavior.
- Song details, result tools, scan details, and settings use progressive disclosure.

## Brand Commitments

The product name is Apple Music Playlist Duplicate Finder. It is not affiliated with Apple and must not imitate Apple Music so closely that it appears to be an Apple product. Its voice is direct, calm, precise, and trustworthy.

## Evidence on Hand

Real product documentation exists in `README.md`, `docs/ARCHITECTURE.md`, and `docs/DEVELOPMENT.md`. README screenshots live in `docs/images/`. MusicKit response fixtures in `tests/fixtures/musickit/` are sanitized and must never contain credentials. No testimonials, usage analytics, customer evidence, or performance claims beyond the repository benchmark output are available.

## Product Principles

1. Trust before speed: exactness, privacy, and scan integrity outrank convenience.
2. Make repetition legible: every duplicate group must explain itself through identity, count, and positions.
3. Guide cleanup without touching the library: the extension clarifies what can be removed in Apple Music but never performs the mutation.
4. Reveal detail progressively: keep the first read calm while making metadata, positions, and scan diagnostics available on demand.
5. Feel like a premium music utility: precise, native-quality, restrained, and worthy of a music library.

## Accessibility & Inclusion

The interface must remain keyboard operable, screen-reader understandable, readable in light and dark themes, robust in forced-colors mode, and usable at the narrow sizes imposed by browser extension popups and pop-out windows.
