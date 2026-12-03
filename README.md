# Jellyfin Web YouTube

Focused YouTube-inspired dark fork of [jellyfin/jellyfin-web](https://github.com/jellyfin/jellyfin-web) (`v12.4`), built as the web companion to [`xom11/jellyfin-android-youtube`](https://github.com/xom11/jellyfin-android-youtube).

Current release line: **`v12.4-custom.2`** (based on `jellyfin-web v12.4`).

## Design Goal

Keep the upstream Jellyfin Web footprint intentionally minimal (13 small surgical hooks instead of heavy theme/header rewrites) so future upstream releases merge cleanly, while keeping YouTube's genuinely useful UX features self-contained under `src/youtube/`:

- **Topic-grouped Home & Playlists preservation:**
  - Default **`All Topics`** home view displays **Continue Watching**, **Playlists** (when non-empty), and each visible library grouped in configured order—rendering 1-click leaf **topic/folder cards** (`#/list?parentId=...`) for nested folder libraries, clean grids for compact libraries, and horizontal video strips for larger libraries.
  - Sticky top chip bar for jumping directly into a single library (with inline **Sub-Topic filter pills** to filter that folder's videos without leaving Home), **`Recently Added`** cross-library view on demand, and optional external status filtering (`All` / `Unpublished` / `Published`).
- **Default newest-first sorting (`DateCreated` / `Descending`):** Applied across modern library tabs, legacy folder lists (`#/list`), and shortcuts, with an idempotent one-time migration (`jf_default_sort_v1`).
- **16:9 YouTube video cards:** Direct fullscreen play (`fullscreen: true`), duration badge, flush `#f03` progress bar, `4K` badge (`>= 3800px`), external status indicator, and `⋮` context menu.
- **Video Chapters timeline & drawer:** Segmented OSD timeline markers, chapter/Trickplay hover preview bubble, and responsive chapters drawer on desktop & mobile browsers.
- **Corner Mini-Player:** Floating `340×192` corner player on desktop and docked bottom bar on mobile browsers with drag/swipe gestures, play/pause, expand back to `#/video`, close stop button, and real-time `#f03` progress bar.
- **Player reliability, deep links & live sync:** `zoomIn` animation fallback preventing black-screen playback stalls, `#/video?id=...` URL synchronization via `history.replaceState`, cold-boot deep-link recovery with post-stop replay guard, live WebSocket + playback event cache invalidation, and safe background bundle update checks.
- **Global `#0f0f0f` YouTube Dark polish:** Self-contained CSS overrides loaded from `src/youtube/theme/youtube.scss` with zero edits to upstream theme/layout/toolbar files.

## Android WebView (`jellyfin-android-youtube`) Compatibility

When running inside the Android wrapper WebView (`NativePlayer` / `ExternalPlayer` enabled):

- Keeps entry bundle filename `main.jellyfin.bundle.js` loaded as a classic deferred `<script defer>`.
- Passes `fullscreen: true` on video playback so native `ExoPlayerPlugin` intercepts seamlessly.
- Automatically disables the Web corner mini-player and Web HTML5 chapters UI to prevent overlap with Android's native mini-player and chapter sheet.
- Avoids `/native/` paths and preserves `Emby.Page.canGoBack()`/`.back()`, `sessions/capabilities/full`, and credential/locale storage contracts.

## Runtime Configuration (`data/config.json`)

You can place an optional `data/config.json` next to `index.html` at deploy time to customize branding, hide auxiliary libraries, assign library colors/icons, or wire an external publication-status JSON feed:

```json
{
  "branding": {
    "appTitle": "YouTube",
    "shortTitle": "YT"
  },
  "hiddenLibraryIds": [
    "optional-32char-dashless-library-id"
  ],
  "sections": [
    {
      "id": "optional-32char-dashless-library-id",
      "nameMatch": "Tutorials",
      "label": "Tutorials",
      "icon": "code",
      "color": "#34d399",
      "rgb": "52, 211, 153",
      "folderDepth": 1
    }
  ],
  "statusFeed": {
    "url": "data/status-feed.json",
    "pollIntervalMs": 60000,
    "label": "Published",
    "publishedLabel": "Published",
    "unpublishedLabel": "Unpublished",
    "keyRules": [
      {
        "type": "prefix-library",
        "prefix": "/media/renders/",
        "preserveSubdirsFor": ["tutorials"],
        "flattenFolders": {
          "tutorials/01 - Intro": "tutorials"
        }
      }
    ]
  }
}
```

If `data/config.json` is absent (`404`), all libraries render normally with sensible defaults.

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
