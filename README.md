<div align="center">

<img src="public/icon-128.png" width="96" alt="">

# Apple Music Playlist Duplicate Finder

Find the songs that show up more than once in your Apple Music playlists.

[**Download v2.2**](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/releases/download/v2.2/apple-music-playlist-duplicate-finder-v2.2.zip) · [Install](#install) · [Privacy](#privacy)

[![CI](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/actions/workflows/ci.yml/badge.svg)](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshot-dark.png">
  <img src="docs/images/screenshot-light.png" width="340" alt="Example scan showing seven repeated songs, their copy counts, and possible-version evidence">
</picture>

<small>Example scan using sample playlist data.</small>

</div>

## Features

- **Exact matches.** Songs are matched by their Apple Music ID, not by title, so different versions of a song stay separate.
- **Positions and evidence.** See every spot in the playlist where a song appears, plus album, duration and Apple Music ID evidence when Apple Music provides it.
- **Possible versions.** Songs with the same title and artist but different Apple Music IDs stay separate and are marked as possible versions.
- **Review list.** Select exact-match groups for a read-only manual review plan, then copy it or save it as CSV.
- **Search, sort and export.** Search by song, artist, album or Apple Music ID, filter by copy count or match type, sort in playlist, bottom-up or alphabetical order, copy a summary, or save CSV.
- **Read-only.** It only shows you what repeats. It never edits, reorders or deletes anything; any removing is up to you in Apple Music.
- **Remembers your last scan** and tells you when the playlist has changed since then.
- **Rescan comparison.** Scan again and a short note shows what changed since your last scan.
- **Separate scan window by default.** Clicking back into Apple Music keeps your scan running. Your window preference is saved.
- **Light and dark themes**, keyboard support, and a toolbar badge with the duplicate count.

## Install

Works in Chrome and Edge 111 or newer. It isn't on the Chrome Web Store, so you load it manually:

1. [Download the ZIP](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/releases/download/v2.2/apple-music-playlist-duplicate-finder-v2.2.zip) and extract it to a folder you'll keep.
2. Go to `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the extracted folder.

To update, extract the new ZIP over the same folder and click **Reload** on the extensions page.

> [!NOTE]
> Download `apple-music-playlist-duplicate-finder-v2.2.zip` from the release, not GitHub's *Source code* archive, which needs to be built first. Each release also has a `.zip.sha256` checksum if you want to [verify it](docs/DEVELOPMENT.md#verify-a-download).

## Usage

1. Open a playlist on [music.apple.com](https://music.apple.com) while signed in.
2. Click the extension icon and press **Scan for duplicates**.
3. The scan starts in a separate window, so you can click back into Apple Music while it runs. Keep that window open until it finishes; its title shows the scan's progress and result, so you can see it finish from the taskbar. The window also shows songs read, percent, elapsed time and remaining time, and **Open playlist** returns to the source tab. To scan in the toolbar popup instead, open **Settings** and turn off **Scan in a separate window**.

The headline shows how many duplicate songs were found. Each row shows a copy-count badge and flags possible versions. Rows start collapsed; expand one row or use Expand all to see the first occurrence and extra-copy positions, along with album, duration and Apple Music ID. Select songs to copy or export a read-only review plan. Copy and CSV exports carry the Apple Music ID evidence too; CSV also includes album and duration when Apple Music provides them. Search appears automatically for larger result sets; for small sets, press `/` or Ctrl+F (Cmd+F on a Mac) to reveal it. The **Filters** menu explains exact-ID matching and contains minimum copies and match type; its badge counts active filters and **Reset** clears them. Sort stays visible in the results toolbar, and **Export** contains copy and CSV controls.

Use the master checkbox (or a row checkbox) to pick songs for export. In the selection bar, **Copy** copies a read-only summary with the scan time and bottom-up position guidance, **Download CSV** exports the selected rows, and **Clear** empties the selection. The extension only shows results. If you want to remove copies, do it yourself in Apple Music, then press **Scan again**. A **Since your last scan** note above the list says how the extra-copy count changed and which songs no longer repeat. If either scan contains songs without usable IDs, the note says changes cannot be confirmed.

Scans stop after a ten-minute limit or 50,000 songs, and a failed scan never shows partial results.

### Troubleshooting

| Message | What to do |
| --- | --- |
| Open a playlist | Go to a playlist on music.apple.com and reopen the popup. |
| The Apple Music player hasn't finished loading | Wait for the player to load, then press Retry connection. |
| Sign in to Apple Music in this tab | Your Apple Music session expired. Sign in again, then press Retry connection. |

## Privacy

Everything runs in your browser. The extension talks only to Apple Music, using the session already open in your tab. No accounts, no analytics, no servers. It asks for just two permissions, `activeTab` and `scripting`, and the last scan is stored locally until you press **Clear results**.

Curious how it works? See [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Development

```sh
npm ci
npx playwright install chromium
npm run check
```

This builds the extension into `dist/` and runs the full test suite. See [DEVELOPMENT.md](docs/DEVELOPMENT.md) for more.

## Contributing

Bug reports and pull requests are welcome. Please read the [contributing guide](.github/CONTRIBUTING.md) first, and report security issues [privately](.github/SECURITY.md).

## License

[MIT](LICENSE). Not affiliated with Apple. Apple Music is a trademark of Apple Inc.
