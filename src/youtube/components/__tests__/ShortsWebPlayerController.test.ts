import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { playbackManager } from 'components/playback/playbackmanager';
import Events from 'utils/events';

import { isShortsWebPlayerActive, mountShortsWebPlayerController } from '../ShortsWebPlayerController';

interface QueuedShortItem extends BaseItemDto {
    playOptions?: {
        fullscreen?: boolean;
        startPositionTicks?: number;
    };
}

interface MockStreamState {
    streamInfo: { mediaType: string; item: QueuedShortItem } | null;
    playlist: QueuedShortItem[];
    playlistIndex: number;
    playbackRate: number;
    siblingItems: BaseItemDto[];
}

const mockState = vi.hoisted((): MockStreamState => ({
    streamInfo: null,
    playlist: [],
    playlistIndex: 0,
    playbackRate: 1,
    siblingItems: []
}));

const mockPlayer = vi.hoisted(() => ({ name: 'Html Video Player', isLocalPlayer: true }));
const mockGetItems = vi.hoisted(() => vi.fn(async () => ({
    data: { Items: mockState.siblingItems }
})));

vi.mock('RootAppRouter', () => ({
    history: {
        listen: vi.fn(() => () => undefined)
    }
}));

vi.mock('../../miniPlayerBus', () => ({
    isMiniPlayerActive: vi.fn(() => false)
}));

vi.mock('lib/globalize', () => ({
    default: {
        getCurrentLocale: vi.fn(() => 'en-US')
    }
}));

vi.mock('lib/jellyfin-apiclient', () => ({
    ServerConnections: {
        currentApiClient: vi.fn(() => ({
            serverId: () => 'srv-1',
            getCurrentUserId: () => 'user-1'
        })),
        getApi: vi.fn(() => ({ __mockApi: true }))
    }
}));

vi.mock('@jellyfin/sdk/lib/utils/api/library-api', () => ({
    getLibraryApi: vi.fn(() => ({
        getItems: mockGetItems
    }))
}));

vi.mock('components/playback/playbackmanager', () => ({
    playbackManager: {
        getCurrentPlayer: vi.fn(() => mockPlayer),
        currentItem: vi.fn(() => {
            if (!mockState.streamInfo) {
                throw new TypeError("Cannot read properties of null (reading 'item')");
            }
            return mockState.streamInfo.item;
        }),
        isPlayingVideo: vi.fn(() => {
            if (!mockState.streamInfo) {
                throw new TypeError("Cannot read properties of null (reading 'mediaType')");
            }
            return mockState.streamInfo.mediaType === 'Video';
        }),
        getPlaylist: vi.fn(async () => mockState.playlist),
        getCurrentPlaylistIndex: vi.fn(() => mockState.playlistIndex),
        nextTrack: vi.fn(),
        previousTrack: vi.fn(),
        queue: vi.fn(async ({ items }: { items: QueuedShortItem[] }) => {
            mockState.playlist = [...mockState.playlist, ...items];
        }),
        getPlaybackRate: vi.fn(() => mockState.playbackRate),
        setPlaybackRate: vi.fn((rate: number) => {
            mockState.playbackRate = rate;
        })
    }
}));

function ensureLocalStorageShim(): void {
    try {
        if (window.localStorage && typeof window.localStorage.clear === 'function') {
            return;
        }
    } catch {
        // Node 26 without --localstorage-file exposes an unusable getter
    }

    const store = new Map<string, string>();
    const memoryStorage: Storage = {
        get length() {
            return store.size;
        },
        clear() {
            store.clear();
        },
        getItem(key: string) {
            return store.has(key) ? store.get(key)! : null;
        },
        key(index: number) {
            return Array.from(store.keys())[index] ?? null;
        },
        removeItem(key: string) {
            store.delete(key);
        },
        setItem(key: string, value: string) {
            store.set(key, String(value));
        }
    };

    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: memoryStorage
    });
}

function makeShortItem(id: string, parentId = 'parent-shorts'): QueuedShortItem {
    return {
        Id: id,
        Name: id,
        ParentId: parentId,
        ServerId: 'srv-1',
        Width: 1080,
        Height: 1920,
        RunTimeTicks: 36 * 10_000_000
    };
}

function mountVideoElement(src: string, durationSec: number, currentTimeSec: number): {
    video: HTMLVideoElement;
    container: HTMLDivElement;
    osdPage: HTMLDivElement;
} {
    const osdPage = document.createElement('div');
    osdPage.id = 'videoOsdPage';
    const bottom = document.createElement('div');
    bottom.className = 'videoOsdBottom';
    osdPage.appendChild(bottom);
    document.body.appendChild(osdPage);

    const container = document.createElement('div');
    container.className = 'videoPlayerContainer';
    const video = document.createElement('video');
    Object.defineProperty(video, 'duration', { configurable: true, value: durationSec });
    Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: currentTimeSec });
    Object.defineProperty(video, 'currentSrc', { configurable: true, value: src });
    container.appendChild(video);
    document.body.appendChild(container);
    return { video, container, osdPage };
}

function createTouchEvent(
    type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel',
    clientX: number,
    clientY: number
): Event {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    const touch = { clientX, clientY } as Touch;
    Object.defineProperty(ev, 'touches', {
        configurable: true,
        value: type === 'touchend' || type === 'touchcancel' ? [] : [touch]
    });
    Object.defineProperty(ev, 'changedTouches', {
        configurable: true,
        value: [touch]
    });
    return ev;
}

function createPointerEvent(
    type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel',
    clientX: number,
    clientY: number,
    pointerType = 'touch',
    pointerId = 1
): Event {
    const ev = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clientX', { configurable: true, value: clientX });
    Object.defineProperty(ev, 'clientY', { configurable: true, value: clientY });
    Object.defineProperty(ev, 'pointerType', { configurable: true, value: pointerType });
    Object.defineProperty(ev, 'pointerId', { configurable: true, value: pointerId });
    Object.defineProperty(ev, 'isPrimary', { configurable: true, value: true });
    return ev;
}

async function flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
    }
}

describe('ShortsWebPlayerController', () => {
    let unmount: (() => void) | null = null;

    beforeEach(() => {
        ensureLocalStorageShim();
        vi.useFakeTimers();
        vi.clearAllMocks();
        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 });
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
        window.location.hash = '#/video?id=short-1';
        window.localStorage.clear();
        document.body.innerHTML = '';
        document.body.className = '';
        mockState.playlist = [makeShortItem('short-1'), makeShortItem('short-2')];
        mockState.playlistIndex = 0;
        mockState.playbackRate = 1;
        mockState.siblingItems = [];
        mockState.streamInfo = {
            mediaType: 'Video',
            item: mockState.playlist[0]
        };
    });

    afterEach(() => {
        unmount?.();
        unmount = null;
        document.body.innerHTML = '';
        document.body.className = '';
        window.location.hash = '';
        window.localStorage.clear();
        mockState.streamInfo = null;
        mockState.playlist = [];
        mockState.playlistIndex = 0;
        mockState.playbackRate = 1;
        mockState.siblingItems = [];
        vi.useRealTimers();
    });

    it('keeps clip transitions alive when playbackstop fires with streamInfo nulled', async () => {
        mountVideoElement('https://example.invalid/short-1.mp4', 36, 12);
        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        const rail = document.querySelector<HTMLElement>('.jf-web-shorts-rail');
        const counter = document.querySelector<HTMLElement>('.jf-web-shorts-counter');
        expect(rail).not.toBeNull();
        expect(rail?.classList.contains('is-hidden')).toBe(false);
        expect(counter?.textContent).toBe('1 / 2');
        expect(isShortsWebPlayerActive()).toBe(true);
        expect(document.body.classList.contains('jf-web-shorts-active')).toBe(true);

        // Mirror PlaybackManager.onPlaybackChanging(): streamInfo is nulled synchronously before 'playbackstop'
        await expect((async () => {
            await Promise.resolve();
            mockState.streamInfo = null;
            Events.trigger(playbackManager, 'playbackstop', [{ nextMediaType: 'Video' }]);
        })()).resolves.toBeUndefined();

        // Deferred refresh timers run while streamInfo is still null without throwing or hiding the rail
        await vi.advanceTimersByTimeAsync(300);
        expect(rail?.classList.contains('is-hidden')).toBe(false);

        // Second Short clip starts cleanly
        mockState.playlistIndex = 1;
        mockState.streamInfo = {
            mediaType: 'Video',
            item: mockState.playlist[1]
        };
        Events.trigger(playbackManager, 'playbackstart', [{ NowPlayingItem: mockState.playlist[1] }]);
        await flushMicrotasks();

        expect(counter?.textContent).toBe('2 / 2');
        expect(rail?.classList.contains('is-hidden')).toBe(false);
    });

    it('auto-advances once on timeupdate at high playbackRate and stamps startPositionTicks=0', async () => {
        window.localStorage.setItem('jfYtWebShortsLoop', 'false');
        mockState.playbackRate = 4;
        const { video } = mountVideoElement('https://example.invalid/short-1.mp4', 36, 34.9);
        const pauseSpy = vi.spyOn(video, 'pause').mockImplementation(() => undefined);

        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        video.dispatchEvent(new Event('timeupdate'));
        expect(playbackManager.nextTrack).toHaveBeenCalledTimes(1);
        expect(pauseSpy).toHaveBeenCalledTimes(1);
        expect(mockState.playlist[1].playOptions?.startPositionTicks).toBe(0);

        // Repeated timeupdate & ended events do not double-advance
        video.currentTime = 35.9;
        video.dispatchEvent(new Event('timeupdate'));
        video.dispatchEvent(new Event('ended'));
        expect(playbackManager.nextTrack).toHaveBeenCalledTimes(1);
    });

    it('intercepts ended in capture phase before HtmlVideoPlayer and auto-advances when timeupdate missed', async () => {
        window.localStorage.setItem('jfYtWebShortsLoop', 'false');
        const { video } = mountVideoElement('https://example.invalid/short-1.mp4', 36, 35.2);
        const nativeEndedSpy = vi.fn();
        video.addEventListener('ended', nativeEndedSpy);

        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        video.dispatchEvent(new Event('ended'));

        expect(nativeEndedSpy).not.toHaveBeenCalled();
        expect(playbackManager.nextTrack).toHaveBeenCalledTimes(1);
        expect(mockState.playlist[1].playOptions?.startPositionTicks).toBe(0);
    });

    it('loops the last Short cleanly in Auto-next mode instead of letting native ended close the player', async () => {
        window.localStorage.setItem('jfYtWebShortsLoop', 'false');
        mockState.playlistIndex = 1;
        mockState.streamInfo = { mediaType: 'Video', item: mockState.playlist[1] };
        const { video } = mountVideoElement('https://example.invalid/short-2.mp4', 36, 36);
        const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
        const nativeEndedSpy = vi.fn();
        video.addEventListener('ended', nativeEndedSpy);

        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        video.dispatchEvent(new Event('ended'));

        expect(nativeEndedSpy).not.toHaveBeenCalled();
        expect(playbackManager.nextTrack).not.toHaveBeenCalled();
        expect(video.currentTime).toBe(0);
        expect(playSpy).toHaveBeenCalledTimes(1);
        const toast = document.querySelector<HTMLElement>('.jf-web-shorts-toast');
        expect(toast?.classList.contains('is-visible')).toBe(true);
    });

    it('toggles cleanly between Loop and Auto-next with clear label, storage sync, toast, and HLS ended fallback', async () => {
        const { video } = mountVideoElement('https://example.invalid/short-1.mp4', 36, 36);
        const playSpy = vi.spyOn(video, 'play').mockResolvedValue(undefined);
        const nativeEndedSpy = vi.fn();
        video.addEventListener('ended', nativeEndedSpy);

        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        const modeBtn = document.querySelector<HTMLButtonElement>('.jf-web-shorts-mode-btn');
        const modeLabel = modeBtn?.querySelector<HTMLElement>('.jf-web-shorts-mode-label');
        expect(modeBtn?.dataset.shortsMode).toBe('loop');
        expect(modeLabel?.textContent).toBe('Loop');
        expect(video.loop).toBe(true);

        // Even if HLS.js fires ended in Loop mode, capture handler intercepts and restarts smoothly
        video.dispatchEvent(new Event('ended'));
        expect(nativeEndedSpy).not.toHaveBeenCalled();
        expect(video.currentTime).toBe(0);
        expect(playSpy).toHaveBeenCalledTimes(1);

        // Toggle to Auto-next
        modeBtn?.click();
        expect(modeBtn?.dataset.shortsMode).toBe('auto-next');
        expect(modeLabel?.textContent).toBe('Auto-next');
        expect(window.localStorage.getItem('jfYtWebShortsLoop')).toBe('false');
        expect(video.loop).toBe(false);
        const toast = document.querySelector<HTMLElement>('.jf-web-shorts-toast');
        expect(toast?.textContent).toContain('Auto-next');
    });

    it('supports center-zone touch swipe with live drag feedback, hint pill, and ignores side zones & controls', async () => {
        const { container, osdPage } = mountVideoElement('https://example.invalid/short-1.mp4', 36, 5);
        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        // Side zone (left 25%: x = 40) should be ignored
        osdPage.dispatchEvent(createTouchEvent('touchstart', 40, 400));
        osdPage.dispatchEvent(createTouchEvent('touchmove', 40, 200));
        osdPage.dispatchEvent(createTouchEvent('touchend', 40, 200));
        expect(playbackManager.nextTrack).not.toHaveBeenCalled();

        // Excluded control (.videoOsdBottom) should be ignored
        const bottom = osdPage.querySelector<HTMLElement>('.videoOsdBottom')!;
        bottom.dispatchEvent(createTouchEvent('touchstart', 200, 400));
        bottom.dispatchEvent(createTouchEvent('touchmove', 200, 200));
        bottom.dispatchEvent(createTouchEvent('touchend', 200, 200));
        expect(playbackManager.nextTrack).not.toHaveBeenCalled();

        // Horizontal swipe in center should be ignored
        osdPage.dispatchEvent(createTouchEvent('touchstart', 200, 400));
        osdPage.dispatchEvent(createTouchEvent('touchmove', 340, 410));
        osdPage.dispatchEvent(createTouchEvent('touchend', 340, 410));
        expect(playbackManager.nextTrack).not.toHaveBeenCalled();

        // Center vertical swipe up -> shows live transform & hint pill, commits to next Short
        osdPage.dispatchEvent(createTouchEvent('touchstart', 200, 450));
        osdPage.dispatchEvent(createTouchEvent('touchmove', 200, 310));
        expect(container.style.transform).toContain('translate3d(0, -140px, 0)');
        const hint = document.querySelector<HTMLElement>('.jf-web-shorts-swipe-hint');
        expect(hint?.classList.contains('is-visible')).toBe(true);
        expect(hint?.classList.contains('is-ready')).toBe(true);

        osdPage.dispatchEvent(createTouchEvent('touchend', 200, 310));
        expect(playbackManager.nextTrack).toHaveBeenCalledTimes(1);
        expect(hint?.classList.contains('is-visible')).toBe(false);

        await vi.advanceTimersByTimeAsync(250);
        expect(container.style.transform).toBe('');
    });

    it('suppresses OSD pointerdown flicker during vertical pointer swipe while preserving single tap', async () => {
        const { osdPage } = mountVideoElement('https://example.invalid/short-1.mp4', 36, 5);
        const osdToggleSpy = vi.fn();
        osdPage.addEventListener('pointerdown', osdToggleSpy);

        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();

        // Vertical pointer swipe should NOT trigger osdPage's pointerdown (toggleOsd)
        osdPage.dispatchEvent(createPointerEvent('pointerdown', 200, 450, 'touch', 7));
        osdPage.dispatchEvent(createPointerEvent('pointermove', 200, 300, 'touch', 7));
        osdPage.dispatchEvent(createPointerEvent('pointerup', 200, 300, 'touch', 7));
        expect(osdToggleSpy).not.toHaveBeenCalled();
        expect(playbackManager.nextTrack).toHaveBeenCalledTimes(1);

        // Quick unmoved single tap in center SHOULD replay pointerdown to toggle OSD
        await vi.advanceTimersByTimeAsync(400);
        osdPage.dispatchEvent(createPointerEvent('pointerdown', 200, 400, 'touch', 8));
        await vi.advanceTimersByTimeAsync(60);
        osdPage.dispatchEvent(createPointerEvent('pointerup', 202, 401, 'touch', 8));
        expect(osdToggleSpy).toHaveBeenCalledTimes(1);
    });

    it('auto-populates sibling Shorts queue when opening a single Short directly', async () => {
        const single = makeShortItem('short-solo');
        mockState.playlist = [single];
        mockState.playlistIndex = 0;
        mockState.streamInfo = { mediaType: 'Video', item: single };
        mockState.siblingItems = [
            makeShortItem('short-older-0'),
            single,
            makeShortItem('short-next-1'),
            makeShortItem('short-next-2')
        ];

        mountVideoElement('https://example.invalid/short-solo.mp4', 25, 2);
        unmount = mountShortsWebPlayerController();
        await flushMicrotasks();
        await flushMicrotasks();

        expect(mockGetItems).toHaveBeenCalledTimes(1);
        expect(playbackManager.queue).toHaveBeenCalledTimes(1);
        expect(mockState.playlist.map(i => i.Id)).toEqual([
            'short-solo',
            'short-next-1',
            'short-next-2',
            'short-older-0'
        ]);
        expect(mockState.playlist[1].playOptions?.startPositionTicks).toBe(0);

        const counter = document.querySelector<HTMLElement>('.jf-web-shorts-counter');
        expect(counter?.textContent).toBe('1 / 4');
    });
});
