<div align="center">

<img src="public/icon-128.png" width="96" alt="">

# Apple Music Playlist Duplicate Finder

Find the songs that show up more than once in your Apple Music playlists.

[**Download v1.0.0**](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/releases/download/v1.0.0/apple-music-playlist-duplicate-finder-v1.0.0.zip) · [Install](#install) · [Privacy](#privacy)

[![CI](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/actions/workflows/ci.yml/badge.svg)](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screenshot-dark.png">
  <img src="docs/images/screenshot-light.png" width="340" alt="Example scan showing seven repeated songs, their playlist positions, and possible-version evidence">
</picture>

<small>Example scan using sample playlist data.</small>

</div>

## Features

- **Exact matches.** Songs are matched by their Apple Music ID, not by title, so different versions of a song stay separate.
- **Positions and evidence.** See every spot in the playlist where a song appears, plus album, duration and Apple Music ID evidence when Apple Music provides it.
- **Possible versions.** Songs with the same title and artist but different Apple Music IDs stay separate and are marked as possible versions.
- **Cleanup list.** Copy or download a read-only, bottom-up cleanup list for manual review in Apple Music.
- **Search, sort and export.** Search by song, artist, album or Apple Music ID. Filter by copy count or possible versions, sort larger result sets, copy the cleanup list, or save CSV.
- **Read-only.** It only shows you what repeats. It never edits, reorders or deletes anything; any removing is up to you in Apple Music.
- **Remembers your last scan** and tells you when the playlist has changed since then.
- **Rescan comparison.** Scan again and a short note shows what changed since your last scan.
- **Separate scan window by default.** Clicking back into Apple Music keeps your scan running. Your window preference is saved.
- **Light and dark themes**, keyboard support, and a toolbar badge with the duplicate count.

## Install

Works in Chrome and Edge 111 or newer. It isn't on the Chrome Web Store, so you load it manually:

1. [Download the ZIP](https://github.com/awishtodiexz/Apple-Music-Playlist-Duplicate-Finder/releases/download/v1.0.0/apple-music-playlist-duplicate-finder-v1.0.0.zip) and extract it to a folder you'll keep.
2. Go to `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and pick the extracted folder.

If you have a higher-numbered edition, export any results you need and remove the old extension before loading this version. Removing it clears its local data.

For future updates, extract the new ZIP over the same folder and click **Reload** on the extensions page.

> [!NOTE]
> Download `apple-music-playlist-duplicate-finder-v1.0.0.zip` from the release, not GitHub's *Source code* archive, which needs to be built first. Each release also has a `.zip.sha256` checksum if you want to [verify it](docs/DEVELOPMENT.md#verify-a-download).

## Usage

1. Open a playlist on [music.apple.com](https://music.apple.com). Sign in to scan a playlist in your library.
2. Click the extension icon and press **Scan for duplicates**.
3. The scan starts in a separate window, so you can click back into Apple Music while it runs. Keep that window open until it finishes; its title shows the scan's progress and result, so you can see it finish from the taskbar. The window also shows songs read, percent, elapsed time and remaining time, and **Open playlist** returns to the source tab. To scan in the toolbar popup instead, open **Settings** and turn off **Scan in a separate window**.

The headline shows how many repeated songs were found. Expand a row or use **Expand all** to see reference and later-copy positions, Apple Music ID, and available album and duration details. Search, sort and filters appear automatically for larger result sets. For a short list, press **Search**, `/` or Ctrl+F (Cmd+F on a Mac) to show them. Use **Filters** to narrow results by minimum copies or possible versions. Its badge counts active filters, and **Reset** clears them. **Copy cleanup list** and **Download CSV** use the songs matching the current search and filters.

The copied cleanup list includes the scan time and a playlist-wide list of later positions, highest first. If you remove copies in Apple Music, press **Scan again** to refresh the positions; when you click back into the scan window after an edit, it warns you that the playlist changed. **Since your last scan** shows which songs stopped repeating and how the extra-copy count changed when both scans identified every song.

Scans stop after a ten-minute limit or 50,000 songs, and a failed scan never shows partial results.

### Troubleshooting

| Message | What to do |
| --- | --- |
| Open a playlist | Go to a playlist on music.apple.com and reopen the popup. |
| The Apple Music player hasn't finished loading | Wait for the player to load, then press Retry connection. |
| Sign in to Apple Music in this tab | Your Apple Music session expired. Sign in again, then press Retry connection. |

## Privacy

Everything runs in your browser. The extension talks only to Apple Music, using the session already open in your tab. No accounts, no analytics, no servers. It asks for just two permissions, `activeTab` and `scripting`, and the last scan is stored locally until you press **Clear saved results**.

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
