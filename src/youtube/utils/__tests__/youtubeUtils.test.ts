import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    DEFAULT_YOUTUBE_CONFIG,
    getCachedYouTubeConfig,
    loadYouTubeConfig,
    subscribeYouTubeConfig,
    type YouTubeWebConfig
} from '../../config';
import {
    formatStatusTooltip,
    getCachedStatusFeed,
    getItemStatusInfo,
    loadStatusFeed,
    resolveStatusPlatform,
    subscribeStatusFeed,
    type StatusFeedState
} from '../../statusFeed';
import { findChapterIndexByTicks, normalizeChapters } from '../chapters';
import { isLibraryHidden, matchStatusKey, resolveLibraryAppearance } from '../configMatcher';
import {
    formatClockSeconds,
    formatDurationTicks,
    formatRelativeDate,
    formatShortDate,
    getWatchProgress
} from '../formatting';
import {
    getResolutionLabel,
    isAuthRoute,
    isHomeRoute,
    isJellyfinItem4K,
    isNativeAndroidShell,
    isVideoRoute,
    normalizeId,
    parseVideoRouteHash
} from '../platform';
import {
    computeChapterJumpTarget,
    computeRelativeSeekTicks,
    pickSubtitleToggleTarget,
    TICKS_PER_SECOND
} from '../playerShortcuts';
import { migrateDefaultSortPreferences, SORT_MIGRATION_FLAG_KEY } from '../sortMigration';
import { buildLeafTopicEntries, cleanTopicSegment } from '../topicFolders';

function createMockStorage(initial: Record<string, string>): Storage {
    const store: Record<string, string> = {};
    for (const k of Object.keys(initial)) {
        store[k] = initial[k];
    }

    return {
        get length(): number {
            return Object.keys(store).length;
        },
        clear(): void {
            for (const k of Object.keys(store)) {
                delete store[k];
            }
        },
        getItem(key: string): string | null {
            return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
        },
        key(index: number): string | null {
            const keys = Object.keys(store);
            return index >= 0 && index < keys.length ? keys[index] : null;
        },
        removeItem(key: string): void {
            delete store[key];
        },
        setItem(key: string, value: string): void {
            store[key] = String(value);
        }
    };
}

describe('platform utils', () => {
    afterEach(() => {
        window.location.hash = '';
        delete window.NativePlayer;
        delete window.ExternalPlayer;
    });

    it('normalizes IDs by stripping hyphens, trimming, and lowercasing', () => {
        expect(normalizeId('  AB12-CD34-EF56  ')).toBe('ab12cd34ef56');
        expect(normalizeId(null)).toBe('');
        expect(normalizeId(undefined)).toBe('');
    });

    it('detects 4K items and formats resolution labels', () => {
        expect(isJellyfinItem4K({ Width: 3840, Height: 2160 })).toBe(true);
        expect(isJellyfinItem4K({ Width: 3800, Height: 1600 })).toBe(true);
        expect(isJellyfinItem4K({ Width: 1920, Height: 1080 })).toBe(false);
        expect(isJellyfinItem4K(null)).toBe(false);

        expect(getResolutionLabel({ Width: 3840, Height: 2160 })).toBe('3840\u00d72160');
        expect(getResolutionLabel({ Width: 0, Height: 1080 })).toBe('');
        expect(getResolutionLabel(undefined)).toBe('');
    });

    it('parses video route hashes and URLs', () => {
        expect(parseVideoRouteHash('#/video?id=item-1&serverId=srv-9')).toEqual({
            itemId: 'item-1',
            serverId: 'srv-9'
        });
        expect(parseVideoRouteHash('/video?id=item-2')).toEqual({
            itemId: 'item-2'
        });
        expect(parseVideoRouteHash('https://example.invalid/web/#/video?id=item-3&serverId=srv-2')).toEqual({
            itemId: 'item-3',
            serverId: 'srv-2'
        });
        expect(parseVideoRouteHash('#/videos?id=item-4')).toBeNull();
        expect(parseVideoRouteHash('#/video')).toBeNull();
        expect(parseVideoRouteHash('#/home?id=item-5')).toBeNull();
    });

    it('checks route helpers and native Android shell', () => {
        window.location.hash = '#/home';
        expect(isHomeRoute()).toBe(true);
        expect(isVideoRoute()).toBe(false);
        expect(isAuthRoute()).toBe(false);

        window.location.hash = '#/video?id=abc';
        expect(isHomeRoute()).toBe(false);
        expect(isVideoRoute()).toBe(true);

        window.location.hash = '#/login';
        expect(isAuthRoute()).toBe(true);
        window.location.hash = '#/selectserver';
        expect(isAuthRoute()).toBe(true);
        window.location.hash = '#/addserver';
        expect(isAuthRoute()).toBe(true);
        window.location.hash = '#/forgotpassword';
        expect(isAuthRoute()).toBe(true);

        expect(isNativeAndroidShell()).toBe(false);
        window.NativePlayer = { isEnabled: () => true };
        expect(isNativeAndroidShell()).toBe(true);
    });
});

describe('formatting utils', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('formats duration ticks and clock seconds', () => {
        expect(formatDurationTicks(null)).toBe('');
        expect(formatDurationTicks(0)).toBe('');
        expect(formatDurationTicks(-100)).toBe('');
        expect(formatDurationTicks(45 * 10000000)).toBe('0:45');
        expect(formatDurationTicks(65 * 10000000)).toBe('1:05');
        expect(formatDurationTicks(600 * 10000000)).toBe('10:00');
        expect(formatDurationTicks(3661 * 10000000)).toBe('1:01:01');

        expect(formatClockSeconds(0)).toBe('0:00');
        expect(formatClockSeconds(-5)).toBe('0:00');
        expect(formatClockSeconds(3661)).toBe('1:01:01');
    });

    it('formats short and relative dates', () => {
        expect(formatShortDate('2026-11-10')).toBe('10/11/2026');
        expect(formatShortDate('2026-11-10T12:00:00Z')).toBe('10/11/2026');
        expect(formatShortDate('not-a-date')).toBe('');

        const baseNow = new Date('2026-11-20T12:00:00Z').getTime();
        vi.spyOn(Date, 'now').mockReturnValue(baseNow);

        expect(formatRelativeDate('2026-11-20T11:59:30Z')).toBe('just now');
        expect(formatRelativeDate('2026-11-20T10:00:00Z')).toBe('2 hours ago');
        expect(formatRelativeDate('2026-11-17T12:00:00Z')).toBe('3 days ago');
        expect(formatRelativeDate('2026-11-06T12:00:00Z')).toBe('2 weeks ago');
        expect(formatRelativeDate('2026-06-20T12:00:00Z')).toBe('5 months ago');
        expect(formatRelativeDate('2025-11-10T12:00:00Z')).toBe('1 year ago');
    });

    it('computes and clamps watch progress', () => {
        expect(getWatchProgress(null)).toEqual({
            played: false,
            positionTicks: 0,
            pct: 0
        });

        expect(getWatchProgress({
            RunTimeTicks: 1000,
            UserData: { Played: true, PlaybackPositionTicks: 950 }
        })).toEqual({
            played: true,
            positionTicks: 950,
            pct: 100
        });

        expect(getWatchProgress({
            RunTimeTicks: 10000,
            UserData: { Played: false, PlaybackPositionTicks: 20, PlayedPercentage: 0.2 }
        })).toEqual({
            played: false,
            positionTicks: 20,
            pct: 1.5
        });

        expect(getWatchProgress({
            RunTimeTicks: 10000,
            UserData: { Played: false, PlaybackPositionTicks: 9990, PlayedPercentage: 99.9 }
        })).toEqual({
            played: false,
            positionTicks: 9990,
            pct: 99.5
        });

        expect(getWatchProgress({
            RunTimeTicks: 1000,
            UserData: { Played: false, PlaybackPositionTicks: 500 }
        })).toEqual({
            played: false,
            positionTicks: 500,
            pct: 50
        });
    });
});

describe('chapters normalization', () => {
    it('returns empty for fewer than 2 chapters or non-positive runtime', () => {
        expect(normalizeChapters(null, 100000000)).toEqual([]);
        expect(normalizeChapters([{ Name: 'Only', StartPositionTicks: 0 }], 100000000)).toEqual([]);
        expect(normalizeChapters([
            { Name: 'A', StartPositionTicks: 0 },
            { Name: 'B', StartPositionTicks: 50000000 }
        ], 0)).toEqual([]);
    });

    it('snaps first chapter <= 2s to 0 and drops tail markers', () => {
        const result = normalizeChapters([
            { Name: 'Opening', StartPositionTicks: 15000000, ImageTag: 'img-1' },
            { Name: 'Main Topic', StartPositionTicks: 60000000, ImageTag: 'img-2' },
            { Name: 'End Marker', StartPositionTicks: 99800000 }
        ], 100000000);

        expect(result).toEqual([
            {
                index: 0,
                apiIndex: 0,
                name: 'Opening',
                startTicks: 0,
                endTicks: 60000000,
                imageTag: 'img-1'
            },
            {
                index: 1,
                apiIndex: 1,
                name: 'Main Topic',
                startTicks: 60000000,
                endTicks: 100000000,
                imageTag: 'img-2'
            }
        ]);
    });

    it('inserts Intro when first chapter starts > 2s, dedupes, enforces spacing, and clamps start', () => {
        const result = normalizeChapters([
            { Name: 'Topic A', StartPositionTicks: 30000000 },
            { Name: 'Topic A', StartPositionTicks: 40000000 },
            { Name: 'Too Close', StartPositionTicks: 30500000 },
            { Name: '', StartPositionTicks: 99300000 }
        ], 100000000, { intro: 'Cold Open', partPrefix: 'Section' });

        expect(result).toEqual([
            {
                index: 0,
                apiIndex: -1,
                name: 'Cold Open',
                startTicks: 0,
                endTicks: 30000000,
                imageTag: ''
            },
            {
                index: 1,
                apiIndex: 0,
                name: 'Topic A',
                startTicks: 30000000,
                endTicks: 99000000,
                imageTag: ''
            },
            {
                index: 2,
                apiIndex: 3,
                name: 'Section 4',
                startTicks: 99000000,
                endTicks: 100000000,
                imageTag: ''
            }
        ]);

        expect(findChapterIndexByTicks(result, 0)).toBe(0);
        expect(findChapterIndexByTicks(result, 29999999)).toBe(0);
        expect(findChapterIndexByTicks(result, 30000000)).toBe(1);
        expect(findChapterIndexByTicks(result, 99500000)).toBe(2);
        expect(findChapterIndexByTicks([], 100)).toBe(-1);
    });

    it('returns empty when filtering leaves fewer than 2 segments', () => {
        const result = normalizeChapters([
            { Name: 'Start', StartPositionTicks: 0 },
            { Name: 'Tiny', StartPositionTicks: 500000 },
            { Name: 'Tail', StartPositionTicks: 99700000 }
        ], 100000000);

        expect(result).toEqual([]);
    });
});

describe('configMatcher utils', () => {
    const sampleConfig: YouTubeWebConfig = {
        hiddenLibraryIds: ['lib-hidden-1'],
        sections: [
            {
                id: 'lib-a-1111',
                label: 'Channel Renders',
                icon: 'smart_display',
                color: '#ff0033',
                folderDepth: 2
            },
            {
                nameMatch: 'Archive',
                label: 'Video Archive',
                icon: 'archive',
                color: '#3ea6ff',
                rgb: '62, 166, 255',
                strongColor: '#65b8ff'
            }
        ],
        statusFeed: {
            url: 'https://example.invalid/status.json',
            keyRules: [
                {
                    type: 'prefix-library',
                    prefix: '/media/renders/',
                    preserveSubdirsFor: ['library-a'],
                    flattenFolders: {
                        'library-a/series-one': 'library-a-s1'
                    }
                },
                {
                    type: 'flat-prefix',
                    prefix: '/media/incoming/',
                    libraryPrefix: 'incoming'
                }
            ]
        }
    };

    it('matches status keys with prefix-library, preserveSubdirsFor, flattenFolders, and flat-prefix', () => {
        const rules = sampleConfig.statusFeed?.keyRules;

        expect(matchStatusKey('/media/renders/library-a/series-one/episode.01.mp4', rules)).toBe('library-a-s1/episode.01');
        expect(matchStatusKey('/media/renders/library-a/vlogs/day-one.mkv', rules)).toBe('library-a/vlogs/day-one');
        expect(matchStatusKey('/media/renders/library-b/2026/clip.mp4', rules)).toBe('library-b/clip');
        expect(matchStatusKey('\\media\\renders\\library-b\\demo.mov', rules)).toBe('library-b/demo');
        expect(matchStatusKey('/mnt/storage/media/incoming/raw-cut.mp4', rules)).toBe('incoming/raw-cut');
        expect(matchStatusKey('/other/path/file.mp4', rules)).toBe('');
        expect(matchStatusKey(null, rules)).toBe('');
    });

    it('resolves library appearance by normalized id, nameMatch, and fallback palette', () => {
        expect(resolveLibraryAppearance({ Id: 'LIB-A-1111', Name: 'Ignored' }, sampleConfig, 3)).toEqual({
            id: 'liba1111',
            label: 'Channel Renders',
            icon: 'smart_display',
            hasCustomIcon: true,
            dividerBefore: false,
            color: '#ff0033',
            rgb: '255, 0, 51',
            strongColor: '#ff0033',
            folderDepth: 2,
            order: 0
        });

        expect(resolveLibraryAppearance({ Id: 'lib-other', Name: 'Media Archive 2026' }, sampleConfig, 0)).toEqual({
            id: 'libother',
            label: 'Video Archive',
            icon: 'archive',
            hasCustomIcon: true,
            dividerBefore: false,
            color: '#3ea6ff',
            rgb: '62, 166, 255',
            strongColor: '#65b8ff',
            folderDepth: 0,
            order: 1
        });

        const fallback = resolveLibraryAppearance({ Id: 'lib-z', Name: 'General' }, sampleConfig, 2);
        expect(fallback.label).toBe('General');
        expect(fallback.order).toBe(4);
        expect(fallback.color).toBe('#2ba640');
        expect(fallback.hasCustomIcon).toBe(false);
        expect(fallback.dividerBefore).toBe(false);
    });

    it('checks hidden libraries using normalized IDs', () => {
        expect(isLibraryHidden('LIB-HIDDEN-1', sampleConfig)).toBe(true);
        expect(isLibraryHidden('libhidden1', sampleConfig)).toBe(true);
        expect(isLibraryHidden('lib-visible', sampleConfig)).toBe(false);
        expect(isLibraryHidden(undefined, sampleConfig)).toBe(false);
    });
});

describe('config and statusFeed loaders', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads config safely on 404 and merges custom config with normalized IDs', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce({
                ok: false,
                status: 404
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    branding: { appTitle: 'DemoTube' },
                    ui: { hideTopFavorites: true, hideDesktopOverflowMore: true },
                    hiddenLibraryIds: ['Lib-Hide-1'],
                    sections: [{ id: 'Sec-1', label: 'Section One', dividerBefore: true }],
                    statusFeed: { url: 'https://example.invalid/feed.json', pollIntervalMs: 30000, allLabel: 'Tất cả' }
                })
            })
            .mockResolvedValueOnce({
                ok: true,
                json: async () => ({
                    ui: { hideContinueWatching: true }
                })
            });

        vi.stubGlobal('fetch', fetchMock);

        const listener = vi.fn();
        const unsubscribe = subscribeYouTubeConfig(listener);

        const fallbackCfg = await loadYouTubeConfig(true);
        expect(fallbackCfg.branding?.appTitle).toBe(DEFAULT_YOUTUBE_CONFIG.branding?.appTitle);
        expect(fallbackCfg.ui?.hideContinueWatching).toBe(false);
        expect(listener).not.toHaveBeenCalled();

        const loadedCfg = await loadYouTubeConfig(true);
        expect(loadedCfg.branding?.appTitle).toBe('DemoTube');
        expect(loadedCfg.branding?.shortTitle).toBe('YT');
        expect(loadedCfg.ui).toEqual({
            hideTopFavorites: true,
            hideDesktopOverflowMore: true,
            hideContinueWatching: false
        });
        expect(loadedCfg.hiddenLibraryIds).toEqual(['libhide1']);
        expect(loadedCfg.sections?.[0]?.id).toBe('sec1');
        expect(loadedCfg.sections?.[0]?.dividerBefore).toBe(true);
        expect(loadedCfg.statusFeed?.allLabel).toBe('Tất cả');
        expect(getCachedYouTubeConfig().branding?.appTitle).toBe('DemoTube');
        expect(listener).toHaveBeenCalledTimes(1);

        const hiddenCwCfg = await loadYouTubeConfig(true);
        expect(hiddenCwCfg.ui).toEqual({
            hideTopFavorites: false,
            hideDesktopOverflowMore: false,
            hideContinueWatching: true
        });
        expect(DEFAULT_YOUTUBE_CONFIG.ui?.hideContinueWatching).toBe(false);
        expect(listener).toHaveBeenCalledTimes(2);

        unsubscribe();
    });

    it('loads status feed, normalizes snake_case fields, preserves version when unchanged, and formats tooltips', async () => {
        const cfg: YouTubeWebConfig = {
            statusFeed: {
                url: 'https://example.invalid/feed.json',
                pollIntervalMs: 60000,
                keyRules: [
                    { type: 'prefix-library', prefix: '/media/renders/' }
                ]
            }
        };

        const rawPayload = {
            items: {
                'library-a/demo-video': {
                    channel: 'Channel Alpha',
                    ['publish_at']: '2026-11-10T09:00:00Z',
                    ['video_id']: 'vid123',
                    url: 'https://example.invalid/watch?v=vid123'
                }
            }
        };

        const fetchMock = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => rawPayload
        });
        vi.stubGlobal('fetch', fetchMock);

        const feedListener = vi.fn();
        const unsubscribe = subscribeStatusFeed(feedListener);

        const state1 = await loadStatusFeed(cfg, true);
        expect(state1.loaded).toBe(true);
        const v1 = state1.version;
        expect(feedListener).toHaveBeenCalledTimes(1);

        const state2 = await loadStatusFeed(cfg, true);
        expect(state2.version).toBe(v1);
        expect(feedListener).toHaveBeenCalledTimes(1);
        expect(getCachedStatusFeed().loaded).toBe(true);

        const info = getItemStatusInfo('/media/renders/library-a/demo-video.mp4', cfg, state2 as StatusFeedState);
        expect(info).toEqual({
            channel: 'Channel Alpha',
            publishAt: '2026-11-10T09:00:00Z',
            videoId: 'vid123',
            url: 'https://example.invalid/watch?v=vid123'
        });

        expect(formatStatusTooltip(info)).toBe('Published \u00b7 Channel Alpha \u00b7 10/11/2026');
        expect(formatStatusTooltip(info, 'Uploaded')).toBe('Uploaded \u00b7 Channel Alpha \u00b7 10/11/2026');
        expect(formatStatusTooltip(null)).toBe('');

        unsubscribe();
    });

    it('resolves facebook-reels platform and platformLabels tooltips accurately', async () => {
        const cfg: YouTubeWebConfig = {
            statusFeed: {
                url: 'https://example.invalid/feed-fb.json',
                pollIntervalMs: 60000,
                label: 'Trạng thái đăng',
                platformLabels: {
                    youtube: 'Đã đăng YouTube',
                    ['facebook-reels']: 'Đã đăng Facebook Reels'
                },
                keyRules: [
                    { type: 'prefix-library', prefix: '/media/renders/' }
                ]
            }
        };

        const rawPayload = {
            items: {
                'yt-code/s17-demo': {
                    channel: 'Xóm Clip',
                    ['publish_at']: '2026-12-07T11:00:00Z',
                    url: 'https://www.facebook.com/reel/123/',
                    platform: 'facebook-reels'
                },
                'yt-code/ep1': {
                    channel: '@xomclipvn',
                    ['publish_at']: '2026-11-28T13:00:00Z',
                    url: 'https://youtu.be/abc'
                }
            }
        };

        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => rawPayload
        }));

        const feed = await loadStatusFeed(cfg, true);
        const fbInfo = getItemStatusInfo('/media/renders/yt-code/02 - Shorts/s17-demo.mp4', cfg, feed);
        const ytInfo = getItemStatusInfo('/media/renders/yt-code/01 - Video dài/ep1.mp4', cfg, feed);

        expect(resolveStatusPlatform(fbInfo)).toBe('facebook-reels');
        expect(resolveStatusPlatform(ytInfo)).toBe('youtube');
        expect(fbInfo?.platform).toBe('facebook-reels');
        expect(ytInfo?.platform).toBeUndefined();

        expect(formatStatusTooltip(fbInfo, 'Published')).toBe('Published \u00b7 Facebook Reels \u00b7 Xóm Clip \u00b7 07/12/2026');
        expect(formatStatusTooltip(fbInfo, 'Published', cfg.statusFeed?.platformLabels)).toBe('Đã đăng Facebook Reels \u00b7 Xóm Clip \u00b7 07/12/2026');
        expect(formatStatusTooltip(ytInfo, 'Published', cfg.statusFeed?.platformLabels)).toBe('Đã đăng YouTube \u00b7 @xomclipvn \u00b7 28/11/2026');
    });
});

describe('sortMigration', () => {
    it('migrates React library views and legacy folder sort keys once and sets migration flag', () => {
        const storage = createMockStorage({
            'homevideos - lib1': JSON.stringify({
                ViewMode: 'grid',
                SortBy: ['SortName'],
                SortOrder: 'Ascending'
            }),
            'movies - lib2': JSON.stringify({
                SortBy: ['SortName'],
                SortOrder: 'Ascending'
            }),
            'musicvideos - lib3': JSON.stringify({
                SortBy: ['SortName'],
                SortOrder: 'Ascending'
            }),
            'folders - lib4': JSON.stringify({
                SortBy: ['IsFolder', 'SortName'],
                SortOrder: 'Ascending'
            }),
            'unrelated - key': JSON.stringify({ Theme: 'dark' }),
            'items-folder1-sortby': 'SortName',
            'items-folder1-sortorder': 'Ascending',
            'items-folder2-Folder-sortby': 'IsFolder,SortName',
            'items-folder2-Folder-sortorder': 'Ascending',
            'user1-items-folder3-Folder-sortby': 'IsFolder,SortName'
        });

        expect(migrateDefaultSortPreferences(storage)).toBe(true);
        expect(storage.getItem(SORT_MIGRATION_FLAG_KEY)).toBe('1');

        expect(JSON.parse(storage.getItem('homevideos - lib1') || '{}')).toEqual({
            ViewMode: 'grid',
            SortBy: ['DateCreated'],
            SortOrder: 'Descending'
        });
        expect(JSON.parse(storage.getItem('movies - lib2') || '{}')).toEqual({
            SortBy: ['DateCreated'],
            SortOrder: 'Descending'
        });
        expect(JSON.parse(storage.getItem('musicvideos - lib3') || '{}')).toEqual({
            SortBy: ['DateCreated'],
            SortOrder: 'Descending'
        });
        expect(JSON.parse(storage.getItem('folders - lib4') || '{}')).toEqual({
            SortBy: ['DateCreated'],
            SortOrder: 'Descending'
        });
        expect(JSON.parse(storage.getItem('unrelated - key') || '{}')).toEqual({
            Theme: 'dark'
        });

        expect(storage.getItem('items-folder1-sortby')).toBe('DateCreated');
        expect(storage.getItem('items-folder1-sortorder')).toBe('Descending');
        expect(storage.getItem('items-folder2-Folder-sortby')).toBe('DateCreated');
        expect(storage.getItem('items-folder2-Folder-sortorder')).toBe('Descending');
        expect(storage.getItem('user1-items-folder3-Folder-sortby')).toBe('DateCreated');
        expect(storage.getItem('user1-items-folder3-Folder-sortorder')).toBe('Descending');

        storage.setItem('items-folder1-sortby', 'SortName');
        expect(migrateDefaultSortPreferences(storage)).toBe(false);
        expect(storage.getItem('items-folder1-sortby')).toBe('SortName');
    });
});

describe('topicFolders helpers', () => {
    it('cleans numeric prefixes while preserving non-empty fallback', () => {
        expect(cleanTopicSegment('01 - Writing')).toBe('Writing');
        expect(cleanTopicSegment('2-Numbered')).toBe('Numbered');
        expect(cleanTopicSegment('03 -   ')).toBe('03 -');
        expect(cleanTopicSegment('General')).toBe('General');
    });

    it('builds sorted leaf topic entries with deepest video assignment and skips empty folders', () => {
        const directItems = [
            { Id: 'f-w', Name: '01 - Writing', IsFolder: true, Path: '/media/study/01 - Writing' },
            { Id: 'f-r', Name: '02 - Reading', IsFolder: true, Path: '/media/study/02 - Reading', RecursiveItemCount: 1 },
            { Id: 'f-empty', Name: '03 - Empty', IsFolder: true, Path: '/media/study/03 - Empty', RecursiveItemCount: 0 }
        ];
        const allFolders = [
            ...directItems,
            { Id: 'f-w1', Name: 'Task 1', IsFolder: true, Path: '/media/study/01 - Writing/Task 1', RecursiveItemCount: 2 },
            { Id: 'f-w2', Name: 'Task 2', IsFolder: true, Path: '/media/study/01 - Writing/Task 2', RecursiveItemCount: 1 }
        ];
        const allVideos = [
            {
                Id: 'v-old',
                Name: 'Lesson 1',
                Path: '/media/study/01 - Writing/Task 1/lesson1.mp4',
                DateCreated: '2026-11-01T10:00:00Z'
            },
            {
                Id: 'v-new',
                Name: 'Lesson 2',
                Path: '/media/study/01 - Writing/Task 1/lesson2.mp4',
                DateCreated: '2026-11-05T10:00:00Z'
            },
            {
                Id: 'v-r',
                Name: 'Reading 1',
                Path: '/media/study/02 - Reading/reading1.mp4',
                DateCreated: '2026-11-03T10:00:00Z'
            }
        ];

        const leaves = buildLeafTopicEntries('Study', directItems, allFolders, allVideos);

        expect(leaves.map(l => `${l.eyebrow}::${l.title}::${l.count}`)).toEqual([
            'Writing::Task 1::2',
            'Writing::Task 2::1',
            'STUDY::Reading::1'
        ]);
        expect(leaves[0].videos.map(v => v.Id)).toEqual(['v-new', 'v-old']);
        expect(leaves[0].videoPaths).toEqual([
            '/media/study/01 - Writing/Task 1/lesson2.mp4',
            '/media/study/01 - Writing/Task 1/lesson1.mp4'
        ]);
        expect(leaves[2].videos.map(v => v.Id)).toEqual(['v-r']);
    });
});

describe('playerShortcuts helpers', () => {
    it('clamps relative seek ticks within [0, runtime - margin]', () => {
        expect(computeRelativeSeekTicks(3 * TICKS_PER_SECOND, -10, 60 * TICKS_PER_SECOND)).toBe(0);
        expect(computeRelativeSeekTicks(20 * TICKS_PER_SECOND, 10, 60 * TICKS_PER_SECOND)).toBe(30 * TICKS_PER_SECOND);
        expect(computeRelativeSeekTicks(55 * TICKS_PER_SECOND, 10, 60 * TICKS_PER_SECOND)).toBe(595000000);
        expect(computeRelativeSeekTicks(20 * TICKS_PER_SECOND, -5, null)).toBe(15 * TICKS_PER_SECOND);
    });

    it('jumps chapters with 3-second restart threshold on previous', () => {
        const segments = [
            { index: 0, apiIndex: 0, name: 'Intro', startTicks: 0, endTicks: 20 * TICKS_PER_SECOND, imageTag: '' },
            { index: 1, apiIndex: 1, name: 'Body', startTicks: 20 * TICKS_PER_SECOND, endTicks: 50 * TICKS_PER_SECOND, imageTag: '' },
            { index: 2, apiIndex: 2, name: 'End', startTicks: 50 * TICKS_PER_SECOND, endTicks: 70 * TICKS_PER_SECOND, imageTag: '' }
        ];

        expect(computeChapterJumpTarget(segments, 5 * TICKS_PER_SECOND, 'next')).toEqual({
            targetTicks: 20 * TICKS_PER_SECOND,
            chapterName: 'Body'
        });
        expect(computeChapterJumpTarget(segments, 60 * TICKS_PER_SECOND, 'next')).toBeNull();
        expect(computeChapterJumpTarget(segments, 25 * TICKS_PER_SECOND, 'prev')).toEqual({
            targetTicks: 20 * TICKS_PER_SECOND,
            chapterName: 'Body'
        });
        expect(computeChapterJumpTarget(segments, 22 * TICKS_PER_SECOND, 'prev')).toEqual({
            targetTicks: 0,
            chapterName: 'Intro'
        });
    });

    it('picks subtitle toggle target remembering last stream and defaulting gracefully', () => {
        const streams = [
            { Index: 2, DisplayTitle: 'English', IsDefault: false },
            { Index: 3, DisplayTitle: 'Vietnamese', IsDefault: true }
        ];

        expect(pickSubtitleToggleTarget([], -1)).toBeNull();
        expect(pickSubtitleToggleTarget(streams, 3)).toEqual({ nextIndex: -1, label: 'CC Off' });
        expect(pickSubtitleToggleTarget(streams, -1, 2)).toEqual({ nextIndex: 2, label: 'English' });
        expect(pickSubtitleToggleTarget(streams, -1, 99)).toEqual({ nextIndex: 3, label: 'Vietnamese' });
        expect(pickSubtitleToggleTarget(streams, -1)).toEqual({ nextIndex: 3, label: 'Vietnamese' });
    });
});
