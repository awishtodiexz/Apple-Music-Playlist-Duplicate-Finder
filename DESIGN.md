# Design system: Studio Session Log

Apple Music Playlist Duplicate Finder is an operate surface: a compact utility people use while editing a playlist. Its visual world is a precise studio session log, not a dashboard, marketing page, or miniature streaming service. The interface is one continuous evidence sheet: measured, warm, exact, and read-only.

## Principles

1. **Evidence before decoration.** Results flag possible versions beside the relevant song. Filters and Settings explain exact-ID matching.
2. **One continuous session sheet.** Hairlines, aligned columns and measured rhythm replace nested cards and dashboard tiles.
3. **Small-surface native quality.** The toolbar popup is 380px wide. The separate window adapts from 240px to a centered 1,120px reading area.
4. **Read-only clarity.** Cleanup output is only local guidance. Removal always remains in Apple Music.
5. **Music through color and measure.** Album-color tiles and clear playlist positions help listeners identify and find copies.

## Color

Light mode uses crisp neutral light surfaces; dark mode uses a control-room ink surface. Accent color is a disciplined signal red. Amber marks possible versions and incomplete identification. Blue marks interactive focus and persistent scan affiliation.

### Light tokens

- `--bg: #f6f7f9` neutral light canvas
- `--surface: #ffffff` raised surface and header
- `--surface-raised: #ffffff` fields and controls
- `--ink: #111418`
- `--muted: #505966`
- `--line: #e2e5ea`
- `--strong-line: #b9c0ca`
- `--accent: #a82148`
- `--accent-deep: #8c1b3c`
- `--accent-soft: #fae8ee`
- `--amber: #8a5603`
- `--amber-soft: #fef3dc`
- `--blue: #3b6399`
- `--on-accent: #ffffff`

### Dark tokens

- `--bg: #0f1419`
- `--surface: #151c23`
- `--surface-raised: #1b232c`
- `--ink: #f0ede4`
- `--muted: #a5afbb`
- `--line: #303944`
- `--strong-line: #586472`
- `--accent: #f06f90`
- `--accent-deep: #f58aa4`
- `--accent-soft: #3a2330`
- `--amber: #e0a442`
- `--amber-soft: #342915`
- `--blue: #86a5c9`
- `--on-accent: #251019`

Dark primary buttons use dark text on the luminous accent for contrast. Never use white text on the dark-theme accent.

`--accent-soft` is reserved for hot surfaces: hover washes and error emphasis. Disabled controls never wear it; they recede to the neutral `--surface` with muted text so dead controls cannot be mistaken for error or interactive states.

## Typography

System sans is used throughout. Playlist names use 18px type, outcome headings 20px, song titles 14px, and secondary text and controls 12–13px. Reserve 11px for compact metadata. Positions, copy counts, scan telemetry and times use tabular numerals.

Long names wrap when expanded. Collapsed song titles fit one line at ordinary widths and two in the narrowest pop-out.

## Layout and spacing

Chrome's toolbar popup needs a fixed 380px body for native auto-sizing. The pop-out uses fluid gutters, a 1,120px maximum width and a full-height fluid column. Narrow windows wrap the compact toolbar rather than scrolling sideways.

Thin dividers separate rows. Checkboxes, artwork, song names, copy counts and disclosure cues share a row center. Expanded song facts sit below the row, with the original and additional positions labeled separately. The sticky toolbar leaves enough room for at least three full rows in the first 640px at the toolbar popup width.

## Components

### Session header

The header carries the local extension mark and product name. A compact pop-out icon and Settings sit at the right. Session log lives inside Settings as diagnostics instead of competing with primary navigation. At narrow widths the brand scope label steps aside and the controls can wrap below. Escape closes an open panel and returns focus to its summary.

### Scan summary

The playlist name identifies the working set, with song count and exact-ID matching directly beneath it. The scan outcome names the repeated-song count once. A compact line gives extra copies, songs scanned and relative scan time. The time moves to its own line when needed and has a tooltip with the exact time. A compact Scan again button sits beside the outcome and drops below it in narrow windows. Filtered results and batches report their own display scope. Stale or uncertain cache freshness appears as a warning.

### Scan progress

The scan heading and human phase guidance lead. Count, percent, elapsed time and estimated remaining time form stable tabular telemetry rows around the native progress bar, avoiding orphaned separators and jumping text. Cancel scan is a compact secondary button with a destructive hover treatment. Session log records historical events. Error, cancellation and cache guidance stay in the status panel.

### Duplicate rows

Each collapsed row contains:

- a generated album-color tile;
- song and artist;
- a pill-shaped total copy count, with amber emphasis for three or more copies;
- possible-version evidence when a same-title deviation exists;
- expansion chevron.

Rows remain compact enough for at least three complete rows in the first 640px-tall results viewport.

### Generated album-color tiles

Apple artwork cannot be shipped or fetched as a remote extension asset under the current security contract. Tiles are deterministic local compositions generated from the Apple Music ID and, when available, the sanitized Apple Music artwork background color. They are evidence-aware visual identifiers, not pretend thumbnails and never remote imagery.

Each tile uses a diagonal two-hue field with an orbital ring and centered dot. Hue varies by identity. Do not weaken the CSP or add network access to replace these tiles.

### Playlist positions

Expanded rows label the earliest position “Reference copy” and all later positions “Later copies,” matching the cleanup list. Large lists show the first 50 positions with a control to reveal the rest in a keyboard-scrollable area.

### Evidence and metadata

Expanded rows expose album, duration, Apple Music ID and match evidence as compact label/value facts. At narrow widths they become stacked label/value rows rather than compressed two-column text. Missing album or duration fields are omitted rather than filling the row with placeholder text; the UI never fabricates differences between exact copies. Incomplete identification is warned once beside the scan summary; lower scan notes carry only different caveats such as unverified totals or freshness.

### Possible versions

Rows start collapsed so the result list stays reviewable at 380px; an Expand all control appears when more than three rows match. Rows that share displayed song and artist but have different Apple Music IDs are marked `Possible version` in amber, with different-ID and album evidence visible below the song and artist. The expanded comparison note also names the Apple Music ID that separates the versions. The Filters disclosure explains exact matching. Possible-version rows remain separate exact-ID groups and are never merged. Expanded rows can compare the two versions side by side using ID, copy count, album and duration.

### Cleanup list

Cleanup output is local, read-only guidance. It never checks off, deletes or reorders Apple Music data.

- `Copy cleanup list` is the primary result action because every exact duplicate group is already a cleanup candidate. Users do not need to select rows before receiving useful guidance.
- `Download CSV` is secondary. Both actions cover every song matching the current search and filters, including rows not drawn yet.
- When search or filters narrow the list, a compact note says the cleanup actions use the matching songs. The copied text also records that filtered scope.
- The copied cleanup list includes a playlist-wide list of later positions, highest first. It always uses bottom-up order, independent of the display sort. It also carries the scan time, scan caveats, guidance for checking scan-time positions in Apple Music, and each song’s Apple Music ID, album and duration when available.
- Expanded row actions are anchored by `Copy details` for one song. There is no second local selection model competing with the main action.

### Filtering and export

Search renders immediately on the first keystroke and combines rapid follow-up keystrokes into one render. Cleanup actions flush and apply the latest query. Search, sort and filters are hidden initially for fewer than twelve duplicate songs, and `/` or Ctrl/Cmd+F reveals them. Filters offers possible versions and minimum copies. Sort supports playlist order, bottom-up review, copy count, song and artist. Copy text carries the Apple Music ID beside positions. CSV includes Apple Music ID, album and duration columns.

## States

Required states are designed as part of the same session sheet:

- connecting and scanning;
- a ready state that explains exact-ID matching, positions and read-only safety instead of repeating the scan button;
- determinate and indeterminate progress;
- scan failure with a concise outcome, safe error code and recovery action;
- empty playlist;
- clean scan;
- unchecked scan;
- duplicates;
- restored cached scan;
- rescan comparison;
- filtered empty results;
- large batched result lists;
- light, dark and forced-colors modes;
- toolbar popup, intermediate pop-out and maximized widths.

## Accessibility contract

- Functional text is at least 11px.
- Body text and controls maintain WCAG contrast in both themes.
- Exact controls remain native buttons, selects, inputs, details and progress elements.
- Rows are keyboard-focusable, and expanded details preserve the same scan evidence without placeholder metadata.
- Status and result announcements use persistent live regions.
- Forced colors keeps meaningful outlines and uses simplified native control rendering.
- Reduced-motion disables meaningful animation.

## Anti-patterns refused

- No dashboard cards, hero metrics, marketing hero, decorative gradients or generic AI utility chrome.
- No remote artwork, fonts, telemetry or backend.
- No deletion, reordering, removal checklist or control that appears to mutate Apple Music.
- No merging same-title versions into exact duplicates.
- No fake metadata differences between exact copies.
