import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { playbackManager } from 'components/playback/playbackmanager';
import { history as routerHistory } from 'RootAppRouter';
import Events from 'utils/events';

import { getCachedYouTubeConfig, subscribeYouTubeConfig } from '../config';
import { isMiniPlayerActive } from '../miniPlayerBus';
import { isNativeAndroidShell, isVideoRoute } from '../utils/platform';
import { isJellyfinItemShort, SHORT_MAX_ASPECT_RATIO } from '../utils/shorts';
import { createShortsWheelController, type ShortNavDirection } from '../utils/shortsWheel';

import './ShortsWebPlayerController.scss';

const LOOP_STORAGE_KEY = 'jfYtWebShortsLoop';
const NAV_COOLDOWN_MS = 260;
const TOUCH_SWIPE_MIN_PX = 60;
const SIDE_ZONE_RATIO = 0.25;
const SVG_NS = 'http://www.w3.org/2000/svg';

let webShortsActive = false;

/**
 * Returns whether the Web Shorts player controller is currently active for a Short video.
 */
export function isShortsWebPlayerActive(): boolean {
    return webShortsActive;
}

interface ShortsPlaybackManager {
    getCurrentPlayer?: () => unknown;
    currentItem?: (player?: unknown) => BaseItemDto | null;
    isPlayingVideo?: (player?: unknown) => boolean;
    getPlaylist?: (player?: unknown) => Promise<BaseItemDto[]>;
    getCurrentPlaylistIndex?: (player?: unknown) => number;
    nextTrack?: (player?: unknown) => void;
    previousTrack?: (player?: unknown) => void;
    getPlaybackRate?: (player?: unknown) => number;
    setPlaybackRate?: (rate: number, player?: unknown) => void;
}

const CONTROL_EXCLUSION = [
    '.videoOsdBottom',
    '.osdHeader',
    '.jf-ch-drawer',
    '.jf-ch-backdrop',
    '.jf-web-shorts-rail',
    '.dialogContainer',
    '.mdl-slider',
    'button',
    'a',
    'input',
    'select',
    'textarea'
].join(', ');

function getPm(): ShortsPlaybackManager {
    return playbackManager as unknown as ShortsPlaybackManager;
}

function readLoopPreference(): boolean {
    try {
        return window.localStorage.getItem(LOOP_STORAGE_KEY) !== 'false';
    } catch {
        return true;
    }
}

function writeLoopPreference(value: boolean): void {
    try {
        window.localStorage.setItem(LOOP_STORAGE_KEY, value ? 'true' : 'false');
    } catch {
        // Ignore restricted storage
    }
}

function getActiveVideoElement(): HTMLVideoElement | null {
    return document.querySelector<HTMLVideoElement>('.videoPlayerContainer video');
}

function hasOpenDialog(): boolean {
    return Boolean(document.querySelector('.dialogContainer .dialog.opened'));
}

function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) {
        return false;
    }
    if (target.isContentEditable) {
        return true;
    }
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function createIconSvg(pathData: string, size = 18): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
}

function isPlaybackShort(item: BaseItemDto | null, video: HTMLVideoElement | null): boolean {
    if (getCachedYouTubeConfig().shorts?.enabled === false) {
        return false;
    }
    if (isJellyfinItemShort(item)) {
        return true;
    }
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return false;
    }
    const aspect = video.videoWidth / video.videoHeight;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    return aspect <= SHORT_MAX_ASPECT_RATIO && (dur === 0 || dur <= 185);
}

function isVideoViewportVisible(target: Element | null): boolean {
    const osdPage = document.getElementById('videoOsdPage');
    if (osdPage && !osdPage.classList.contains('hide')) {
        return true;
    }
    return Boolean(target?.closest('#videoOsdPage, .videoPlayerContainer, .jf-web-shorts-rail'));
}

function formatRateLabel(rate: number): string {
    const rounded = Math.round(rate * 100) / 100;
    return `${rounded % 1 === 0 ? rounded.toFixed(1) : rounded}\u00d7`;
}

/**
 * Mounts YouTube Shorts keyboard/wheel/swipe navigation, loop toggle, and speed controls on Web video OSD.
 */
export function mountShortsWebPlayerController(): () => void {
    if (isNativeAndroidShell()) {
        return () => {
            // Handled natively inside ExoPlayer on Android
        };
    }

    let loopEnabled = readLoopPreference();
    let active = false;
    let queueIndex = 0;
    let queueLength = 0;
    let lastNavAt = 0;
    let transitioningUntil = 0;
    let autoAdvancedForSrc = '';
    let boundVideo: HTMLVideoElement | null = null;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchActive = false;
    const refreshTimers: number[] = [];
    const wheelController = createShortsWheelController();

    const setActive = (next: boolean) => {
        active = next;
        webShortsActive = next;
    };

    const isTransitioningShort = () => Date.now() < transitioningUntil && isVideoRoute();

    const clearRefreshTimers = () => {
        while (refreshTimers.length > 0) {
            const id = refreshTimers.pop();
            if (id !== undefined) {
                window.clearTimeout(id);
            }
        }
    };

    const rail = document.createElement('div');
    rail.className = 'jf-web-shorts-rail is-hidden';

    const tagEl = document.createElement('div');
    tagEl.className = 'jf-web-shorts-tag';

    const syncTagAppearance = () => {
        const shortCfg = getCachedYouTubeConfig().shorts;
        const isFbReels = shortCfg?.icon === 'facebook-reels';
        tagEl.textContent = (shortCfg?.label || 'Shorts').toUpperCase();
        tagEl.classList.toggle('jf-web-shorts-tag--fb-reels', isFbReels);
    };
    syncTagAppearance();

    const counterEl = document.createElement('div');
    counterEl.className = 'jf-web-shorts-counter';
    counterEl.textContent = '1 / 1';

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'jf-web-shorts-btn';
    prevBtn.title = 'Previous Short (\u2191)';
    prevBtn.setAttribute('aria-label', 'Previous Short');
    prevBtn.appendChild(createIconSvg('M7.41 15.41L12 10.83l4.59 4.58L18 14l-6-6-6 6z'));

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'jf-web-shorts-btn';
    nextBtn.title = 'Next Short (\u2193)';
    nextBtn.setAttribute('aria-label', 'Next Short');
    nextBtn.appendChild(createIconSvg('M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z'));

    const loopBtn = document.createElement('button');
    loopBtn.type = 'button';
    loopBtn.className = 'jf-web-shorts-btn';
    loopBtn.appendChild(createIconSvg('M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z'));

    const speedWrap = document.createElement('div');
    speedWrap.className = 'jf-web-shorts-speed';
    const speedRow = document.createElement('div');
    speedRow.className = 'jf-web-shorts-speed-row';

    const speedMinusBtn = document.createElement('button');
    speedMinusBtn.type = 'button';
    speedMinusBtn.className = 'jf-web-shorts-speed-step';
    speedMinusBtn.textContent = '-';
    speedMinusBtn.setAttribute('aria-label', 'Decrease speed');

    const speedValBtn = document.createElement('button');
    speedValBtn.type = 'button';
    speedValBtn.className = 'jf-web-shorts-speed-val';
    speedValBtn.textContent = '1.0\u00d7';
    speedValBtn.title = 'Reset speed to 1.0x';

    const speedPlusBtn = document.createElement('button');
    speedPlusBtn.type = 'button';
    speedPlusBtn.className = 'jf-web-shorts-speed-step';
    speedPlusBtn.textContent = '+';
    speedPlusBtn.setAttribute('aria-label', 'Increase speed');

    speedRow.appendChild(speedMinusBtn);
    speedRow.appendChild(speedPlusBtn);
    speedWrap.appendChild(speedValBtn);
    speedWrap.appendChild(speedRow);

    rail.appendChild(tagEl);
    rail.appendChild(counterEl);
    rail.appendChild(prevBtn);
    rail.appendChild(nextBtn);
    rail.appendChild(loopBtn);
    rail.appendChild(speedWrap);

    const ensureRailMounted = () => {
        if (document.body && !document.body.contains(rail)) {
            document.body.appendChild(rail);
        }
    };

    const getCurrentRate = (): number => {
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        const pmRate = player ? pm.getPlaybackRate?.(player) : undefined;
        if (typeof pmRate === 'number' && Number.isFinite(pmRate) && pmRate > 0) {
            return pmRate;
        }
        const video = getActiveVideoElement();
        return video && Number.isFinite(video.playbackRate) && video.playbackRate > 0 ? video.playbackRate : 1;
    };

    const applyPlaybackRate = (nextRate: number) => {
        const clamped = Math.max(0.25, Math.min(4, Math.round(nextRate * 100) / 100));
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        try {
            if (player && typeof pm.setPlaybackRate === 'function') {
                pm.setPlaybackRate(clamped, player);
            }
        } catch {
            // Fallback to HTMLVideoElement
        }
        const video = getActiveVideoElement();
        if (video) {
            video.playbackRate = clamped;
        }
        speedValBtn.textContent = formatRateLabel(clamped);
    };

    const updateUi = () => {
        ensureRailMounted();
        syncTagAppearance();
        const shouldShow = active && !isMiniPlayerActive();
        rail.classList.toggle('is-hidden', !shouldShow);

        if (!shouldShow) {
            return;
        }

        const safeLen = Math.max(1, queueLength);
        const safeIdx = Math.max(0, Math.min(safeLen - 1, queueIndex));
        counterEl.textContent = `${safeIdx + 1} / ${safeLen}`;
        prevBtn.disabled = safeIdx <= 0;
        nextBtn.disabled = safeIdx >= safeLen - 1;
        loopBtn.classList.toggle('is-active', loopEnabled);
        loopBtn.title = loopEnabled ? 'Lặp clip Short (đang bật)' : 'Tự chuyển Short tiếp theo';
        loopBtn.setAttribute('aria-label', loopBtn.title);
        speedValBtn.textContent = formatRateLabel(getCurrentRate());
    };

    const navigateShort = (direction: ShortNavDirection, fromWheel = false): boolean => {
        if (!active && !isTransitioningShort()) {
            return false;
        }
        const now = Date.now();
        if (now - lastNavAt < NAV_COOLDOWN_MS) {
            return false;
        }
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        if (!player) {
            return false;
        }

        if (direction === 'prev' && queueIndex <= 0) {
            return false;
        }
        if (direction === 'next' && queueIndex >= queueLength - 1) {
            return false;
        }

        lastNavAt = now;
        transitioningUntil = now + 2500;
        queueIndex = direction === 'prev' ?
            Math.max(0, queueIndex - 1) :
            Math.min(Math.max(0, queueLength - 1), queueIndex + 1);
        updateUi();

        if (direction === 'prev') {
            pm.previousTrack?.(player);
        } else {
            pm.nextTrack?.(player);
        }

        if (!fromWheel) {
            wheelController.reset();
        }
        return true;
    };

    const onVideoTimeUpdate = () => {
        if (!active || !boundVideo) {
            return;
        }
        boundVideo.loop = loopEnabled;
        if (loopEnabled || queueIndex >= queueLength - 1) {
            return;
        }
        const dur = boundVideo.duration;
        if (Number.isFinite(dur) && dur > 0.5 && boundVideo.currentTime >= dur - 0.18) {
            const srcKey = `${boundVideo.currentSrc}-${queueIndex}`;
            if (autoAdvancedForSrc !== srcKey) {
                autoAdvancedForSrc = srcKey;
                navigateShort('next');
            }
        }
    };

    const onVideoLoadedMeta = () => {
        refreshPlaybackState();
    };

    const unbindVideo = () => {
        if (!boundVideo) {
            return;
        }
        boundVideo.loop = false;
        boundVideo.removeEventListener('timeupdate', onVideoTimeUpdate);
        boundVideo.removeEventListener('loadedmetadata', onVideoLoadedMeta);
        boundVideo = null;
    };

    const bindVideo = (video: HTMLVideoElement | null) => {
        if (boundVideo === video) {
            if (boundVideo) {
                boundVideo.loop = active && loopEnabled;
            }
            return;
        }
        unbindVideo();
        if (!video) {
            return;
        }
        boundVideo = video;
        boundVideo.loop = active && loopEnabled;
        boundVideo.addEventListener('timeupdate', onVideoTimeUpdate);
        boundVideo.addEventListener('loadedmetadata', onVideoLoadedMeta);
    };

    const refreshPlaybackState = () => {
        if (!isVideoRoute()) {
            transitioningUntil = 0;
            setActive(false);
            wheelController.reset();
            queueIndex = 0;
            queueLength = 0;
            unbindVideo();
            updateUi();
            return;
        }

        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        const video = getActiveVideoElement();
        const playingVideo = Boolean(player && pm.isPlayingVideo?.(player));

        if (!playingVideo) {
            if (isTransitioningShort()) {
                updateUi();
                return;
            }
            setActive(false);
            wheelController.reset();
            queueIndex = 0;
            queueLength = 0;
            unbindVideo();
            updateUi();
            return;
        }

        const item = pm.currentItem?.(player) || null;
        const isShort = isPlaybackShort(item, video);
        if (isShort) {
            transitioningUntil = 0;
            setActive(true);
        } else if (item || !isTransitioningShort()) {
            transitioningUntil = 0;
            setActive(false);
            wheelController.reset();
        }
        bindVideo(video);

        if (active && typeof pm.getPlaylist === 'function') {
            void pm.getPlaylist(player).then((list) => {
                queueLength = Array.isArray(list) ? list.length : 1;
                const rawIdx = pm.getCurrentPlaylistIndex?.(player);
                queueIndex = typeof rawIdx === 'number' && rawIdx >= 0 ? rawIdx : 0;
                updateUi();
            }).catch(() => {
                queueLength = 1;
                queueIndex = 0;
                updateUi();
            });
        } else {
            updateUi();
        }
    };

    const scheduleRefresh = () => {
        clearRefreshTimers();
        refreshPlaybackState();
        refreshTimers.push(
            window.setTimeout(refreshPlaybackState, 60),
            window.setTimeout(refreshPlaybackState, 280)
        );
    };

    prevBtn.addEventListener('click', () => {
        navigateShort('prev');
    });
    nextBtn.addEventListener('click', () => {
        navigateShort('next');
    });
    loopBtn.addEventListener('click', () => {
        loopEnabled = !loopEnabled;
        writeLoopPreference(loopEnabled);
        if (boundVideo) {
            boundVideo.loop = active && loopEnabled;
        }
        updateUi();
    });
    speedMinusBtn.addEventListener('click', () => {
        applyPlaybackRate(getCurrentRate() - 0.25);
    });
    speedPlusBtn.addEventListener('click', () => {
        applyPlaybackRate(getCurrentRate() + 0.25);
    });
    speedValBtn.addEventListener('click', () => {
        applyPlaybackRate(1);
    });

    const onKeyDown = (e: KeyboardEvent) => {
        if (!active || isMiniPlayerActive() || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) {
            return;
        }
        if (hasOpenDialog() || isEditableTarget(e.target)) {
            return;
        }
        if (e.code === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            navigateShort('prev');
        } else if (e.code === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            navigateShort('next');
        }
    };

    const onWheel = (e: WheelEvent) => {
        if (
            (!active && !isTransitioningShort())
            || !isVideoRoute()
            || isMiniPlayerActive()
            || hasOpenDialog()
            || e.ctrlKey
            || e.metaKey
        ) {
            return;
        }
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('.jf-ch-drawer')) {
            e.stopPropagation();
            return;
        }
        if (target?.closest('.dialogContainer, .actionSheet, select, textarea')) {
            return;
        }
        if (!isVideoViewportVisible(target)) {
            return;
        }

        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const dir = wheelController.consume({
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaMode: e.deltaMode,
            timestamp: Date.now(),
            viewportHeight: window.innerHeight || 800
        });
        if (dir) {
            navigateShort(dir, true);
        }
    };

    const onTouchStart = (e: TouchEvent) => {
        if (
            (!active && !isTransitioningShort())
            || isMiniPlayerActive()
            || hasOpenDialog()
            || e.touches.length !== 1
        ) {
            touchActive = false;
            return;
        }
        const target = e.target instanceof Element ? e.target : null;
        if (!target || !target.closest('#videoOsdPage, .videoPlayerContainer') || target.closest(CONTROL_EXCLUSION)) {
            touchActive = false;
            return;
        }
        const touch = e.touches[0];
        const width = window.innerWidth || 1;
        const leftEdge = width * SIDE_ZONE_RATIO;
        const rightEdge = width * (1 - SIDE_ZONE_RATIO);
        if (touch.clientX < leftEdge || touch.clientX > rightEdge) {
            touchActive = false;
            return;
        }
        touchStartX = touch.clientX;
        touchStartY = touch.clientY;
        touchActive = true;
    };

    const onTouchMove = (e: TouchEvent) => {
        if (!touchActive || e.touches.length !== 1) {
            return;
        }
        const touch = e.touches[0];
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - touchStartY;
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.2) {
            e.preventDefault();
        }
    };

    const onTouchEnd = (e: TouchEvent) => {
        if (!touchActive) {
            return;
        }
        touchActive = false;
        if (e.type !== 'touchend' || e.changedTouches.length === 0) {
            return;
        }
        const touch = e.changedTouches[0];
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - touchStartY;
        if (Math.abs(dy) >= TOUCH_SWIPE_MIN_PX && Math.abs(dy) > Math.abs(dx) * 1.5) {
            navigateShort(dy < 0 ? 'next' : 'prev');
        }
    };

    const onPlaybackStart = () => {
        autoAdvancedForSrc = '';
        scheduleRefresh();
    };

    const onPlaybackStop = (_e: unknown, stopInfo?: { nextMediaType?: string }) => {
        autoAdvancedForSrc = '';
        if (active && isVideoRoute() && stopInfo?.nextMediaType === 'Video') {
            transitioningUntil = Math.max(transitioningUntil, Date.now() + 2500);
        }
        scheduleRefresh();
    };

    const onViewBeforeShow = (e: globalThis.Event) => {
        if ((e.target as Element | null)?.id === 'videoOsdPage') {
            scheduleRefresh();
        }
    };

    const unlistenHistory = routerHistory.listen(scheduleRefresh);
    const unsubscribeConfig = subscribeYouTubeConfig(() => {
        syncTagAppearance();
        scheduleRefresh();
    });
    window.addEventListener('hashchange', scheduleRefresh);
    window.addEventListener('popstate', scheduleRefresh);
    window.addEventListener('viewshow', scheduleRefresh);
    document.addEventListener('viewbeforeshow', onViewBeforeShow, true);
    Events.on(playbackManager, 'playbackstart', onPlaybackStart);
    Events.on(playbackManager, 'playerchange', onPlaybackStart);
    Events.on(playbackManager, 'playbackstop', onPlaybackStop);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });

    refreshPlaybackState();

    return () => {
        clearRefreshTimers();
        unlistenHistory();
        unsubscribeConfig();
        unbindVideo();
        rail.remove();
        setActive(false);
        Events.off(playbackManager, 'playbackstart', onPlaybackStart);
        Events.off(playbackManager, 'playerchange', onPlaybackStart);
        Events.off(playbackManager, 'playbackstop', onPlaybackStop);
        window.removeEventListener('hashchange', scheduleRefresh);
        window.removeEventListener('popstate', scheduleRefresh);
        window.removeEventListener('viewshow', scheduleRefresh);
        document.removeEventListener('viewbeforeshow', onViewBeforeShow, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('wheel', onWheel, { capture: true });
        window.removeEventListener('touchstart', onTouchStart);
        window.removeEventListener('touchmove', onTouchMove, { capture: true });
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
    };
}
