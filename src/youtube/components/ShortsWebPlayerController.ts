import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { playbackManager } from 'components/playback/playbackmanager';
import Events from 'utils/events';

import { isMiniPlayerActive } from '../miniPlayerBus';
import { isNativeAndroidShell, isVideoRoute } from '../utils/platform';
import { isJellyfinItemShort, SHORT_MAX_ASPECT_RATIO } from '../utils/shorts';

import './ShortsWebPlayerController.scss';

const LOOP_STORAGE_KEY = 'jfYtWebShortsLoop';
const WHEEL_THRESHOLD_PX = 35;
const NAV_COOLDOWN_MS = 450;
const TOUCH_SWIPE_MIN_PX = 60;
const SIDE_ZONE_RATIO = 0.25;
const SVG_NS = 'http://www.w3.org/2000/svg';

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
    let autoAdvancedForSrc = '';
    let boundVideo: HTMLVideoElement | null = null;
    let touchStartX = 0;
    let touchStartY = 0;
    let touchActive = false;

    const rail = document.createElement('div');
    rail.className = 'jf-web-shorts-rail is-hidden';

    const tagEl = document.createElement('div');
    tagEl.className = 'jf-web-shorts-tag';
    tagEl.textContent = 'SHORTS';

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

    const navigateShort = (direction: 'prev' | 'next'): boolean => {
        if (!active) {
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

        if (direction === 'prev') {
            if (queueIndex <= 0) {
                return false;
            }
            lastNavAt = now;
            pm.previousTrack?.(player);
            return true;
        }

        if (queueIndex >= queueLength - 1) {
            return false;
        }
        lastNavAt = now;
        pm.nextTrack?.(player);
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
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        const video = getActiveVideoElement();
        const playingVideo = Boolean(player && pm.isPlayingVideo?.(player));

        if (!isVideoRoute() || !playingVideo) {
            active = false;
            queueIndex = 0;
            queueLength = 0;
            unbindVideo();
            updateUi();
            return;
        }

        const item = pm.currentItem?.(player) || null;
        active = isPlaybackShort(item, video);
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
        if (!active || isMiniPlayerActive() || hasOpenDialog()) {
            return;
        }
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (!target || !target.closest('#videoOsdPage') || target.closest(CONTROL_EXCLUSION)) {
            return;
        }
        if (Math.abs(e.deltaY) < WHEEL_THRESHOLD_PX) {
            return;
        }
        if (navigateShort(e.deltaY > 0 ? 'next' : 'prev')) {
            e.preventDefault();
        }
    };

    const onTouchStart = (e: TouchEvent) => {
        if (!active || isMiniPlayerActive() || hasOpenDialog() || e.touches.length !== 1) {
            touchActive = false;
            return;
        }
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (!target || !target.closest('#videoOsdPage') || target.closest(CONTROL_EXCLUSION)) {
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

    const onTouchEnd = (e: TouchEvent) => {
        if (!touchActive || e.changedTouches.length === 0) {
            touchActive = false;
            return;
        }
        touchActive = false;
        const touch = e.changedTouches[0];
        const dx = touch.clientX - touchStartX;
        const dy = touch.clientY - touchStartY;
        if (Math.abs(dy) >= TOUCH_SWIPE_MIN_PX && Math.abs(dy) > Math.abs(dx) * 1.5) {
            navigateShort(dy < 0 ? 'next' : 'prev');
        }
    };

    const onPlaybackChange = () => {
        autoAdvancedForSrc = '';
        window.setTimeout(refreshPlaybackState, 50);
    };

    Events.on(playbackManager, 'playbackstart', onPlaybackChange);
    Events.on(playbackManager, 'playbackstop', onPlaybackChange);
    window.addEventListener('hashchange', onPlaybackChange);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchend', onTouchEnd, { passive: true });

    refreshPlaybackState();

    return () => {
        unbindVideo();
        rail.remove();
        Events.off(playbackManager, 'playbackstart', onPlaybackChange);
        Events.off(playbackManager, 'playbackstop', onPlaybackChange);
        window.removeEventListener('hashchange', onPlaybackChange);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('wheel', onWheel);
        window.removeEventListener('touchstart', onTouchStart);
        window.removeEventListener('touchend', onTouchEnd);
    };
}
