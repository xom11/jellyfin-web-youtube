# Jellyfin Web YouTube

Lightweight, upgrade-friendly custom fork of [jellyfin/jellyfin-web](https://github.com/jellyfin/jellyfin-web) (`v12.4`), built as the web companion to [`xom11/jellyfin-android-youtube`](https://github.com/xom11/jellyfin-android-youtube).

Current release line: **`v12.4-custom.8`** (based on `jellyfin-web v12.4`).

## Design Philosophy

- **Keep Jellyfin's original theme & UI familiar across Web and Android** with only **14 small upstream hooks** (making future `jellyfin-web` upgrades effortless to rebase).
- Keep every custom enhancement modular under `src/youtube/` and configured via optional runtime `data/config.json`.

## Selected YouTube & Usability Features

- **YouTube Shorts Feed (`#/shorts`), Shelf & Format Distinction:** Automatically distinguishes Shorts (`width / height <= 0.85` & duration `<= 185s`) from long-form videos, renders an aggregated Shorts shelf on Home + dedicated `#/shorts` portrait feed page (including configured `shorts.sourceLibraryIds` such as hidden `-short` libraries), separates `Video dài` vs `Shorts` inside mixed libraries (`yt-code`), adds `SHORTS` badges with uncropped portrait thumbnails, provides `All / Videos / Shorts` filters alongside publication status filters, passes ordered Shorts queues to Android ExoPlayer / Web player (plus automatic sibling queue enrichment when opening a single Short), and includes 3-zone center vertical swipe with live drag feedback/hints, `↑`/`↓`/wheel navigation, Auto-next vs Loop mode toggle (with capture-phase `ended` handling), and speed controls on Web.

- **Topic-grouped Home & Playlists preserved:** Renders **Continue Watching**, **Playlists**, and configured library sections—with 1-click leaf topic/folder cards (`#/list?parentId=...`) for nested folder libraries, clean grids for compact libraries, and horizontal video strips for larger libraries, plus optional `Published` / `Unpublished` status filters.
- **Default newest-first sorting (`DateCreated` / `Descending`):** Enabled across modern library views, legacy folder lists (`#/list`), and shortcuts, with an idempotent one-time migration (`jf_default_sort_v1`).
- **One-tap fullscreen thumbnail play:** Clicking/tapping video thumbnails plays directly in fullscreen (`fullscreen: true`), while context menus and details routes remain accessible.
- **Top nav & drawer customization:** Filters hidden libraries (`hiddenLibraryIds`), orders libraries, applies per-library pill colors/icons, and optionally hides top-bar `Favorites` or desktop `More ▾`.
- **Video Chapters timeline & drawer:** Segmented OSD timeline markers, chapter/Trickplay hover preview bubble, and responsive chapters drawer on desktop & mobile browsers.
- **Corner Mini-Player:** Floating `340×192` corner player on desktop and docked bottom bar on mobile browsers with minimize button, drag/swipe gestures, and `I` shortcut.
- **YouTube Web Player Shortcuts (`src/youtube/components/YouTubePlayerShortcuts.ts`):**
  - `I`: Toggle corner mini-player
  - `C`: Toggle subtitles (remembers your last track)
  - `J` / `L`: Seek `-10s` / `+10s`
  - `←` / `→`: Seek `-5s` / `+5s`
  - `Shift+←` / `Shift+→` or `[` / `]`: Jump to previous/next chapter (3s restart threshold)
  - `0`–`9`: Jump to `0%`–`90%`
  - Hold left mouse button (`350ms`) on video viewport: Temporary `2×` playback speed, restoring previous speed on release
- **Player reliability, deep links & live sync:** `zoomIn` animation fallback preventing black-screen stalls, `#/video?id=...` URL sync via `history.replaceState`, cold-boot deep-link recovery with post-stop replay guard, live WebSocket + playback sync, `4K` badge (`>= 3800px`), and `#f03` progress/OSD scrubber bars.

## Android WebView (`jellyfin-android-youtube`) Compatibility

When running inside the Android wrapper WebView (`NativePlayer` / `ExternalPlayer` enabled):

- Keeps entry bundle filename `main.jellyfin.bundle.js` loaded as a classic deferred `<script defer>`.
- Passes `fullscreen: true` on video playback so native `ExoPlayerPlugin` intercepts cleanly.
- Automatically yields/disables the Web corner mini-player, Web HTML5 chapters UI, and Web keyboard/mouse shortcuts so native Android player controls have zero conflict.
- Avoids `/native/` paths and preserves `Emby.Page.canGoBack()`/`.back()`, `sessions/capabilities/full`, and credential/locale storage contracts.

## Runtime Configuration (`data/config.json`)

Place an optional `data/config.json` next to `index.html` at deploy time to customize hidden libraries, top-bar flags (`ui`), section colors/icons/dividers, and external publication status feed rules (`statusFeed`). If absent (`404`), Jellyfin Web renders all libraries normally with sensible defaults.

## Development & Building

Requires **Node.js 24** (`node -v >= 24`):

```sh
npm ci --no-audit
rm -rf node_modules/sass-embedded*
npm run build:check
npm run lint
npm run stylelint
npm test
npm run build:production
```

## Releases

GitHub Actions (`.github/workflows/custom-build.yaml`) builds pushes to `custom` and tags matching `v*-custom.*`, attaching `jellyfin-web-v<version>.tar.gz` and `SHA256SUMS.txt` to the GitHub Release.
