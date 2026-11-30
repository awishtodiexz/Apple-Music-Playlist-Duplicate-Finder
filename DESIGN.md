# Design system: Studio Session Log

Apple Music Playlist Duplicate Finder is an operate surface: a compact utility people use while editing a playlist. Its visual world is a precise studio session log, not a dashboard, marketing page, or miniature streaming service. The interface is one continuous evidence sheet: measured, warm, exact, and read-only.

## Principles

1. **Evidence before decoration.** The results state the exact Apple Music ID rule once, and deviations from it are marked before asking for attention.
2. **One continuous session sheet.** Hairlines, aligned columns and measured rhythm replace nested cards and dashboard tiles.
3. **Small-surface native quality.** The popup is designed for 380px first, then adapts down to 240px in a pop-out instead of stretching into a desktop layout.
4. **Read-only clarity.** Selection only builds a local review plan. Removal always remains in Apple Music.
5. **Music through color and measure.** Album-color tiles, playlist-position rulers and tabular numerals carry the musical identity.

## Color

Light mode uses crisp neutral light surfaces; dark mode uses a control-room ink surface. Accent color is a disciplined signal red. Amber marks possible versions and incomplete identification. Blue marks local review-list selection.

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

The product uses the platform system sans because it is a native-quality browser utility and cannot ship remote fonts under the extension security contract. Monospace is reserved for measurement: playlist positions, counts, scan timestamps and Apple Music IDs.

- Playlist name: 25px/1.04, weight 800, tight negative tracking.
- Scan outcome: 35px/.94, weight 800, tight negative tracking.
- Row song title: 14px/1.25, weight 700.
- Row artist and body copy: 12px.
- Functional metadata, badges and controls: 11px minimum.
- Section labels: 11px uppercase with measured letter spacing.
- Position data: `ui-monospace`, `Cascadia Mono`, `Consolas`, 11px with tabular numerals.

Text below 11px is not used for functional copy. Long names wrap anywhere; song and artist rows clamp only while collapsed and expand with the row.

## Layout and spacing

The popup body is fixed at 380px because Chrome toolbar-popup autosizing breaks with viewport-relative sizing. Pop-out windows may shrink to 240px. The shared gutter is 20px, reduced to 16px below 340px.

- Related metadata is tightly grouped; separate scan, review and settings regions are separated generously.
- Rows are separated by full hairlines rather than cards.
- The sticky results bar carries only persistent search and review-selection controls. It has horizontal inset, eight-pixel vertical inset and a translucent session-paper background so content does not flush against its edge. Filter, sort and export controls scroll with the sheet instead of enlarging the sticky overlay.
- The first viewport prioritizes playlist, outcome, scan action, review controls and the first duplicate rows.
- Expanded rows open into a full-width evidence block: ruler, positions, metadata, copy guidance and actions share the same left edge.

## Components

### Session header

A slim theme-aware header carries the circular duplicate mark, product name and theme control. It matches the active light or dark surface and stays quieter than the scan outcome below. Below 280px the circular mark steps aside so the wordmark stays on one clean line; the wordmark and theme control always remain.

### Scan summary

The outcome headline is the largest type on the surface. Scan time uses mono measurement type. Completion, empty and unchecked states use a small circular outcome mark above the headline. Duplicate outcomes omit the mark because the review list is the content.

The summary enters with one short opacity-and-vertical motion (`outcome-in`, 260ms, exponential ease-out). Reduced-motion users receive no meaningful motion.

### Scan progress

Active scans present a dedicated status card with a static accent dot, tabular progress metrics, and a smooth pill progress bar. The native progress element keeps the accessibility semantics; the accent fill remains visible for determinate scans and moves with the numeric percentage. Do not add border/overflow/background directly to the `progress` element; those properties suppress Chromium's progress-value rendering. Use the progress-bar pseudo-element for the track. While scanning, the inert scan button is hidden and Cancel scan becomes a full-width secondary action. After results appear, Scan again stays full-width and accent-filled while the session log stays collapsed by default unless an error or warning needs attention.

### Duplicate rows

Each collapsed row contains:

- a generated album-color tile;
- song and artist;
- copy count;
- possible-version evidence when a same-title deviation exists;
- expansion chevron.

Rows remain compact enough for at least three complete rows in the first 640px-tall results viewport.

### Generated album-color tiles

Apple artwork cannot be shipped or fetched as a remote extension asset under the current security contract. Tiles are deterministic local compositions generated from the Apple Music ID and, when available, the sanitized Apple Music artwork background color. They are evidence-aware visual identifiers, not pretend thumbnails and never remote imagery.

Each tile uses a diagonal two-hue field with an orbital ring and centered dot. Hue varies by identity. Do not weaken the CSP or add network access to replace these tiles.

### Position ruler

The position ruler is the signature measurement component. It carries mono endpoint labels, quarter divisions, a tall accent first-copy tick and shorter neutral later-copy ticks. Positions are scaled against the scanned playlist length. Large copy counts are sampled to at most about 64 visible ticks; exact positions remain available as text.

### Evidence and metadata

Expanded rows expose album, duration, Apple Music ID and match evidence as compact label/value facts. At narrow widths they become stacked label/value rows rather than compressed two-column text. Missing metadata says “Not provided”; the UI never fabricates differences between exact copies. Incomplete identification is warned once beside the scan summary; lower scan notes carry only different caveats such as unverified totals or freshness.

### Reference and later copies

The positions line keeps the first occurrence visibly separate from later copies. One concise note explains that exact copies are identical, the earliest position is the reference copy, and later positions are reviewed manually in Apple Music. Positions are not repeated in separate lanes.

### Possible versions

Rows that share displayed song and artist but have different Apple Music IDs are marked `Possible version` in amber, with structured same-title/different-ID and album evidence visible without expansion; the album evidence wraps as its own measured line at narrow widths instead of breaking arbitrarily after the separator. The expanded comparison note also names the Apple Music ID that separates the versions. Exact matching is stated once beside the results instead of repeated on every row, so the deviation carries the loud color. Possible-version rows remain separate exact-ID groups and are never merged. Expanded rows can compare the two versions side by side using ID, copy count, album and duration.

### Review list

Selection creates a local, read-only review list. It never checks off, deletes or reorders Apple Music data.

- `Select visible` applies to the currently filtered result set.
- Selected rows receive an external blue measurement edge and subtle blue tint, leaving the position-ruler origin unobstructed.
- Row actions are `Copy details` and `Select` / `Selected`, spanning the row cleanly.
- The selection bar is a plain control row, not a nested tinted box: the count is blue mono measurement text, followed by standard Copy selected, CSV and Clear controls.
- Copy selected text explains that the extension is read-only and manual removal happens only in Apple Music. It carries the Apple Music ID plus album and duration evidence when available.
- Bulk selection does not re-render the list, so expanded rows stay open.

### Filtering and export

Search is immediate and debounced only for keystroke bursts. Filters include minimum copies and match type. Sort supports playlist order, copy count, song and artist. Copy and CSV export always describe their filtered scope. Copy text carries the Apple Music ID beside positions; CSV appends Apple Music ID, album and duration columns after the original position columns.

## States

Required states are designed as part of the same session sheet:

- connecting and scanning;
- determinate and indeterminate progress;
- scan failure led by a large Scan failed outcome, safe error code and then recovery action;
- empty playlist;
- clean scan;
- unchecked scan;
- duplicates;
- restored cached scan;
- rescan comparison;
- filtered empty results;
- large batched result lists;
- selected review-list rows;
- light, dark and forced-colors modes;
- popup and narrow pop-out widths.

## Accessibility contract

- Functional text is at least 11px.
- Body text and controls maintain WCAG contrast in both themes.
- Exact controls remain native buttons, selects, inputs, details and progress elements.
- Rows are keyboard-focusable and expansion state is preserved across bulk selection.
- Status and result announcements use persistent live regions.
- Forced colors keeps meaningful outlines and uses simplified native control rendering.
- Reduced-motion disables meaningful animation.

## Anti-patterns refused

- No dashboard cards, hero metrics, marketing hero, decorative gradients or generic AI utility chrome.
- No remote artwork, fonts, telemetry or backend.
- No deletion, reordering, removal checklist or control that appears to mutate Apple Music.
- No merging same-title versions into exact duplicates.
- No fake metadata differences between exact copies.
