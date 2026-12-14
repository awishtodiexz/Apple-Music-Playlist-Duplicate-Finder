# How it works

The extension is a Manifest V3 popup written in TypeScript with plain HTML and CSS. There is no backend, content script or telemetry.

## Reading a playlist

When you open the popup on a playlist, it reads the playlist ID from the tab's URL. It then uses the `scripting` API to run a small, self-contained function in the page, which calls the MusicKit instance Apple Music has already set up. That function makes read-only requests and sends back only the track fields the extension needs, never tokens or cookies.

Each scan reads fresh playlist metadata before fetching tracks. The bridge requests up to 100 tracks per page. Public catalog playlists use the catalog endpoint, and library playlists require a signed-in session. The reader checks contiguous offsets, continuation links and any total Apple supplies. A catalog page without a total or continuation can end the scan. The library reader probes for an empty page when the response gives neither. A continuation followed by an empty page fails validation. The reader checks the playlist's name, modification date, version hash and any available total again at the end.

Network errors, timeouts, rate limits and 5xx responses are retried twice with backoff, honoring `Retry-After` up to 60 seconds. Other errors are not retried.

A scan is capped at ten minutes, 50,000 entries, 2,000 pages and 16 million characters of metadata. Canceling or hitting a limit discards the scan; if there was a previous result, it stays on screen, labeled as the previous scan.

## Matching duplicates

Two entries are the same song only if they share a reliable ID:

1. The catalog song ID, from `playParams.catalogId` or a typed `songs` resource.
2. Otherwise, a library song ID (`i.…`), when it maps cleanly to a single catalog song.

Titles are never used, and entries without a usable ID are left out and counted separately. Matching is a single linear pass after all pages are read, so the library-to-catalog mapping sees the whole playlist. Results keep the order in which songs first appear and render 50 at a time. The reader may also return optional album, duration and artwork-background-color fields; they are validated, cached only in bounded form and used for display evidence, never for identity matching.

## Storage

The last completed scan and the theme choice are kept in `localStorage` (`amdf:last-scan:v1`, `amdf:theme:v1`). The cache is size-limited, validated on load, and marked stale when the playlist's markers or track count change. Scan windows share one cache. Reads, saves, and clears use one Web Lock. Clear saved results only deletes the entry for the scan shown in that window.

The scan-window preference is saved separately (`amdf:scan-window:v1`) and defaults to a separate window. The popup hands a scan to a window pinned to the source tab. Its startup request is consumed once and checked against the connected playlist before scanning. Reloading the window restores results without starting another scan. Open window focuses the live scan window for that source tab, or opens a new one if none exists. Scanning with such a window already open focuses it instead of duplicating it; the scan is handed over as a single-use, short-lived storage entry (`amdf:scan-request:v1:<tab>`) the open window's storage listener consumes. A scan already running fulfills the handoff, while a window still connecting leaves the validated entry stored and starts it when the playlist is ready. A pop-out re-checks its tab when it regains focus: in-place playlist edits fire no tab events, so focus is the only chance to notice that a failure with no retry, such as an over-limit playlist, may have recovered. With results on screen it also re-reads the playlist's markers, falling back to the first page's total, and warns when they differ from the scan. A failed check is ignored and the results stay as they are.

Rescan comparisons use exact duplicate identities from the previous completed scan, including a restored cached scan. If a group gains or loses its catalog ID, a one-to-one match on a known library song ID keeps it from being labeled resolved or new. The cache may omit these optional library IDs to fit within storage limits. Comparisons are shown for the current session and withheld when either scan contains unidentified songs.

## Limitations

- Apple's API has no snapshot reads. Editing a playlist mid-scan is usually caught, but an edit that keeps the same track count may not be.
- Scans use a separate window by default and continue when it loses focus. Closing that window cancels its scan. Choosing to scan in the toolbar popup also cancels scanning when the popup loses focus.
- The integration relies on Apple's web player, which can change without notice.
- The `amdf:cancel:*` channel runs in the page world, so a hostile page could observe its name or dispatch a forged cancel. That is an accepted residual: the worst outcome is a denied scan, never leaked data or escalated access.

## Source layout

| File | Purpose |
| --- | --- |
| [`popup.ts`](../src/popup.ts) | Popup state and rendering |
| [`playlist-url.ts`](../src/playlist-url.ts) | Parses the playlist route from the tab URL |
| [`musickit-bridge.ts`](../src/musickit-bridge.ts) | Read-only MusicKit calls, run inside the page |
| [`browser-source.ts`](../src/browser-source.ts) | Injects the bridge and handles cancellation |
| [`playlist-reader.ts`](../src/playlist-reader.ts) | Pagination, retries, limits and consistency checks |
| [`duplicates.ts`](../src/duplicates.ts) | Groups entries by song identity |
| [`results.ts`](../src/results.ts) | Search, sort, copy text and CSV |
| [`storage.ts`](../src/storage.ts) | Cached last scan and theme preference |
| [`theme.ts`](../src/theme.ts), [`errors.ts`](../src/errors.ts), [`types.ts`](../src/types.ts) | Shared helpers and types |

The popup has one read-only results view. Exact identity determines grouping; optional metadata only explains the evidence. The first occurrence is labeled the reference copy because exact copies are identical, but the extension never deletes, reorders or selects anything in Apple Music. Cleanup copy and CSV are generated locally in the popup. A rescan adds a passive comparison note above the same list. Song details, resolved-song details, the scan history, and settings use native disclosures, while the filter controls open a popover menu. Identification and freshness warnings remain visible outside collapsed song details.
