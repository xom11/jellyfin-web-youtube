import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_YOUTUBE_CONFIG, loadYouTubeConfig } from '../../config';
import {
    buildShortsQueueWindow,
    classifyVideosByFormat,
    getItemDimensions,
    isExplicitShortSourceItem,
    isJellyfinItemShort,
    mergeAndSortShorts,
    SHORT_MAX_DURATION_TICKS
} from '../shorts';

describe('shorts detection and queue helpers', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('extracts dimensions from item or fallback video MediaStream', () => {
        expect(getItemDimensions({ Width: 1080, Height: 1920 })).toEqual({ width: 1080, height: 1920 });
        expect(getItemDimensions({
            MediaSources: [{
                MediaStreams: [
                    { Type: 'Audio', Width: null, Height: null },
                    { Type: 'Video', Width: 2160, Height: 3840 }
                ]
            }]
        })).toEqual({ width: 2160, height: 3840 });
        expect(getItemDimensions(null)).toEqual({ width: 0, height: 0 });
    });

    it('detects Shorts accurately using portrait aspect ratio and duration cap', () => {
        expect(isJellyfinItemShort({ Width: 1080, Height: 1920, RunTimeTicks: 45 * 10_000_000 })).toBe(true);
        expect(isJellyfinItemShort({ Width: 2160, Height: 3840, RunTimeTicks: 59 * 10_000_000 })).toBe(true);
        expect(isJellyfinItemShort({ PrimaryImageAspectRatio: 0.5625, RunTimeTicks: 30 * 10_000_000 })).toBe(true);

        // Too long -> not a Short even if portrait
        expect(isJellyfinItemShort({
            Width: 1080,
            Height: 1920,
            RunTimeTicks: SHORT_MAX_DURATION_TICKS + 10_000_000
        })).toBe(false);

        // Landscape or square -> not a Short
        expect(isJellyfinItemShort({ Width: 1920, Height: 1080, RunTimeTicks: 45 * 10_000_000 })).toBe(false);
        expect(isJellyfinItemShort({ Width: 1080, Height: 1080, RunTimeTicks: 45 * 10_000_000 })).toBe(false);
        expect(isJellyfinItemShort({ Width: 0, Height: 0 })).toBe(false);
    });

    it('handles explicit short source libraries gracefully when metadata is missing', () => {
        expect(isExplicitShortSourceItem({ Id: '1' })).toBe(true);
        expect(isExplicitShortSourceItem({ Id: '2', Width: 1920, Height: 1080 })).toBe(false);
        expect(isExplicitShortSourceItem({
            Id: '3',
            RunTimeTicks: SHORT_MAX_DURATION_TICKS + 10_000_000
        })).toBe(false);
    });

    it('classifies videos into longVideos and shortVideos preserving order', () => {
        const items = [
            { Id: 'ep1', Width: 1920, Height: 1080, RunTimeTicks: 300 * 10_000_000 },
            { Id: 's01', Width: 1080, Height: 1920, RunTimeTicks: 50 * 10_000_000 },
            { Id: 'ep2', Width: 3840, Height: 2160, RunTimeTicks: 180 * 10_000_000 },
            { Id: 's02', Width: 2160, Height: 3840, RunTimeTicks: 55 * 10_000_000 }
        ];
        const { longVideos, shortVideos } = classifyVideosByFormat(items);
        expect(longVideos.map(v => v.Id)).toEqual(['ep1', 'ep2']);
        expect(shortVideos.map(v => v.Id)).toEqual(['s01', 's02']);
    });

    it('merges and deduplicates Shorts sorted newest-first', () => {
        const listA = [
            { Id: 'a-1', DateCreated: '2026-12-01T10:00:00Z' },
            { Id: 'b-2', DateCreated: '2026-12-03T10:00:00Z' }
        ];
        const listB = [
            { Id: 'B-2', DateCreated: '2026-12-03T10:00:00Z' },
            { Id: 'c-3', DateCreated: '2026-12-04T12:00:00Z' }
        ];
        const merged = mergeAndSortShorts([listA, listB]);
        expect(merged.map(i => i.Id)).toEqual(['c-3', 'b-2', 'a-1']);
    });

    it('builds centered Shorts queue windows within maxSize bounds', () => {
        const items = Array.from({ length: 12 }, (_, idx) => `id-${idx}`);

        expect(buildShortsQueueWindow(items, 3, 20)).toEqual({
            items,
            startIndex: 3
        });

        const mid = buildShortsQueueWindow(items, 7, 5);
        expect(mid.items).toEqual(['id-5', 'id-6', 'id-7', 'id-8', 'id-9']);
        expect(mid.startIndex).toBe(2);

        const tail = buildShortsQueueWindow(items, 11, 5);
        expect(tail.items).toEqual(['id-7', 'id-8', 'id-9', 'id-10', 'id-11']);
        expect(tail.startIndex).toBe(4);

        expect(buildShortsQueueWindow([], 0, 5)).toEqual({ items: [], startIndex: 0 });
    });

    it('merges shorts configuration cleanly in config.ts', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                shorts: {
                    enabled: true,
                    showInNav: true,
                    showHomeShelf: false,
                    label: 'Video ngắn',
                    sourceLibraryIds: [
                        '175FDB55-A150-4D89-0B08-6A4B029FC3F3',
                        '175fdb55a1504d890b086a4b029fc3f3',
                        '2126da462da2e0c0fe1ec73fff54e153'
                    ]
                }
            })
        }));

        const cfg = await loadYouTubeConfig(true);
        expect(cfg.shorts).toEqual({
            enabled: true,
            showInNav: true,
            showHomeShelf: false,
            label: 'Video ngắn',
            sourceLibraryIds: [
                '175fdb55a1504d890b086a4b029fc3f3',
                '2126da462da2e0c0fe1ec73fff54e153'
            ]
        });
        expect(DEFAULT_YOUTUBE_CONFIG.shorts?.enabled).toBe(true);
    });

    it('merges disabled shorts flags cleanly in config.ts', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                ui: { hideContinueWatching: true },
                shorts: {
                    enabled: false,
                    showInNav: false,
                    showHomeShelf: false
                }
            })
        }));

        const cfg = await loadYouTubeConfig(true);
        expect(cfg.ui?.hideContinueWatching).toBe(true);
        expect(cfg.shorts).toEqual({
            enabled: false,
            showInNav: false,
            showHomeShelf: false,
            label: 'Shorts',
            sourceLibraryIds: []
        });
    });

    it('merges facebook-reels icon, Reels label, and platformLabels in config.ts', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => ({
                shorts: {
                    enabled: true,
                    showInNav: true,
                    showHomeShelf: true,
                    label: 'Reels',
                    icon: 'facebook-reels'
                },
                statusFeed: {
                    url: 'data/yt-status.json',
                    platformLabels: {
                        youtube: 'Đã đăng YouTube',
                        ['facebook-reels']: 'Đã đăng Facebook Reels'
                    }
                }
            })
        }));

        const cfg = await loadYouTubeConfig(true);
        expect(cfg.shorts?.icon).toBe('facebook-reels');
        expect(cfg.shorts?.label).toBe('Reels');
        expect(cfg.statusFeed?.platformLabels).toEqual({
            youtube: 'Đã đăng YouTube',
            ['facebook-reels']: 'Đã đăng Facebook Reels'
        });
    });
});
