import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { playbackManager } from 'components/playback/playbackmanager';
import { ServerConnections } from 'lib/jellyfin-apiclient';

import { isMiniPlayerActive, toggleMiniPlayer } from '../miniPlayerBus';
import { normalizeChapters, type NormalizedChapterSegment } from '../utils/chapters';
import { isNativeAndroidShell, isVideoRoute, normalizeId } from '../utils/platform';
import {
    computeChapterJumpTarget,
    computeRelativeSeekTicks,
    pickSubtitleToggleTarget,
    type SubtitleStreamCandidate
} from '../utils/playerShortcuts';

import './YouTubePlayerShortcuts.scss';

const HOLD_SPEED_DELAY_MS = 350;
const HOLD_MOVE_THRESHOLD_PX = 10;
const TOAST_DURATION_MS = 950;
const DOUBLE_SPEED_RATE = 2;

const CONTROL_EXCLUSION_SELECTOR = [
    '.videoOsdBottom',
    '.osdHeader',
    '.jf-ch-drawer',
    '.jf-ch-backdrop',
    '.jf-ch-pill',
    '.jf-ch-pill-row',
    '.jf-web-shorts-rail',
    '.mdl-slider',
    '.sliderContainer',
    '.dialogContainer',
    'button',
    'a',
    'input',
    'select',
    'textarea'
].join(', ');

interface PlaybackManagerExtended {
    getCurrentPlayer?: () => unknown;
    currentItem?: (player?: unknown) => BaseItemDto | null;
    currentMediaSource?: (player?: unknown) => { MediaStreams?: Array<SubtitleStreamCandidate & { Type?: string }> } | null;
    isPlayingVideo?: (player?: unknown) => boolean;
    getCurrentTicks?: (player?: unknown) => number;
    currentTime?: (player?: unknown) => number;
    duration?: (player?: unknown) => number;
    seek?: (ticks: number, player?: unknown) => void;
    seekPercent?: (percent: number, player?: unknown) => void;
    previousChapter?: (player?: unknown) => void;
    nextChapter?: (player?: unknown) => void;
    getSubtitleStreamIndex?: (player?: unknown) => number;
    setSubtitleStreamIndex?: (index: number, player?: unknown) => void;
    getPlaybackRate?: (player?: unknown) => number;
    setPlaybackRate?: (rate: number, player?: unknown) => void;
}

function getPm(): PlaybackManagerExtended {
    return playbackManager as unknown as PlaybackManagerExtended;
}

function isPlayingVideoSafe(pm: PlaybackManagerExtended, player: unknown): boolean {
    if (!player) {
        return false;
    }
    try {
        return Boolean(pm.isPlayingVideo?.(player));
    } catch {
        return false;
    }
}

function getVisibleVideoOsd(): HTMLElement | null {
    const osd = document.getElementById('videoOsdPage');
    if (!osd || osd.classList.contains('hide') || !isVideoRoute()) {
        return null;
    }
    return osd;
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
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return !target.classList.contains('mdl-slider');
    }
    return Boolean(target.closest('[contenteditable="true"], .dialogContainer'));
}

function getActiveVideoElement(): HTMLVideoElement | null {
    return document.querySelector<HTMLVideoElement>('.videoPlayerContainer video');
}

function getCurrentTicksSafe(pm: PlaybackManagerExtended, player: unknown): number {
    try {
        if (typeof pm.getCurrentTicks === 'function') {
            return pm.getCurrentTicks(player) || 0;
        }
        if (typeof pm.currentTime === 'function') {
            return Math.round((pm.currentTime(player) || 0) * 10_000);
        }
    } catch {
        // Ignore transient player reads
    }
    const v = getActiveVideoElement();
    return v && Number.isFinite(v.currentTime) ? Math.round(v.currentTime * 10_000_000) : 0;
}

function getRuntimeTicksSafe(pm: PlaybackManagerExtended, player: unknown, item: BaseItemDto | null): number {
    try {
        if (typeof pm.duration === 'function') {
            const dur = pm.duration(player);
            if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
                return dur;
            }
        }
    } catch {
        // Fallback to item metadata
    }
    if (item?.RunTimeTicks && item.RunTimeTicks > 0) {
        return item.RunTimeTicks;
    }
    const v = getActiveVideoElement();
    return v && Number.isFinite(v.duration) && v.duration > 0 ?
        Math.round(v.duration * 10_000_000) :
        0;
}

class OsdsShortcutToast {
    private toastEl: HTMLDivElement | null = null;
    private speedEl: HTMLDivElement | null = null;
    private toastTimer = 0;

    showToast(text: string): void {
        if (!text) {
            return;
        }
        if (!this.toastEl) {
            this.toastEl = document.createElement('div');
            this.toastEl.className = 'jf-yt-osd-toast';
            this.toastEl.setAttribute('aria-live', 'polite');
            document.body.appendChild(this.toastEl);
        }

        this.toastEl.textContent = text;
        this.toastEl.classList.add('is-visible');
        if (this.toastTimer) {
            window.clearTimeout(this.toastTimer);
        }
        this.toastTimer = window.setTimeout(() => {
            this.toastEl?.classList.remove('is-visible');
            this.toastTimer = 0;
        }, TOAST_DURATION_MS);
    }

    setSpeedVisible(visible: boolean): void {
        if (visible) {
            if (!this.speedEl) {
                this.speedEl = document.createElement('div');
                this.speedEl.className = 'jf-yt-speed-pill';
                this.speedEl.textContent = '2\u00d7 \u23e9';
                document.body.appendChild(this.speedEl);
            }
            this.speedEl.classList.add('is-visible');
        } else if (this.speedEl) {
            this.speedEl.classList.remove('is-visible');
        }
    }

    destroy(): void {
        if (this.toastTimer) {
            window.clearTimeout(this.toastTimer);
            this.toastTimer = 0;
        }
        this.toastEl?.remove();
        this.toastEl = null;
        this.speedEl?.remove();
        this.speedEl = null;
    }
}

export function mountYouTubePlayerShortcuts(): () => void {
    if (isNativeAndroidShell()) {
        return () => {
            // Disabled inside native Android shell
        };
    }

    const ui = new OsdsShortcutToast();
    const rememberedSubByItemId = new Map<string, number>();
    const chapterCache = new Map<string, { ts: number; segments: NormalizedChapterSegment[] }>();

    let holdTimer = 0;
    let holdActive = false;
    let holdStartX = 0;
    let holdStartY = 0;
    let savedPlaybackRate = 1;
    let suppressNextClick = false;
    let suppressClearTimer = 0;

    const getSegmentsForItem = async (item: BaseItemDto | null, runtimeTicks: number): Promise<NormalizedChapterSegment[]> => {
        if (!item?.Id || runtimeTicks <= 0) {
            return [];
        }
        const nid = normalizeId(item.Id);
        const direct = normalizeChapters(item.Chapters, runtimeTicks);
        if (direct.length >= 2) {
            chapterCache.set(nid, { ts: Date.now(), segments: direct });
            return direct;
        }

        const cached = chapterCache.get(nid);
        if (cached && Date.now() - cached.ts < 60_000) {
            return cached.segments;
        }

        try {
            const apiClient = ServerConnections.currentApiClient();
            const userId = apiClient?.getCurrentUserId();
            if (apiClient && userId) {
                const full = await apiClient.getItem(userId, item.Id);
                const segs = normalizeChapters(full?.Chapters, full?.RunTimeTicks || runtimeTicks);
                chapterCache.set(nid, { ts: Date.now(), segments: segs });
                return segs;
            }
        } catch {
            // Ignore transient chapter lookup failure
        }
        return [];
    };

    const seekRelativeSeconds = (pm: PlaybackManagerExtended, player: unknown, deltaSec: number) => {
        const item = pm.currentItem?.(player) || null;
        const currentTicks = getCurrentTicksSafe(pm, player);
        const runtimeTicks = getRuntimeTicksSafe(pm, player, item);
        const target = computeRelativeSeekTicks(currentTicks, deltaSec, runtimeTicks);
        pm.seek?.(target, player);
        ui.showToast(deltaSec < 0 ? `\u00ab ${Math.abs(deltaSec)}s` : `${deltaSec}s \u00bb`);
    };

    const jumpChapter = async (pm: PlaybackManagerExtended, player: unknown, direction: 'prev' | 'next') => {
        const item = pm.currentItem?.(player) || null;
        const currentTicks = getCurrentTicksSafe(pm, player);
        const runtimeTicks = getRuntimeTicksSafe(pm, player, item);
        const segments = await getSegmentsForItem(item, runtimeTicks);
        const target = computeChapterJumpTarget(segments, currentTicks, direction);

        if (target) {
            pm.seek?.(target.targetTicks, player);
            ui.showToast(target.chapterName);
            return;
        }

        if (direction === 'prev') {
            pm.previousChapter?.(player);
        } else {
            pm.nextChapter?.(player);
        }
    };

    const toggleSubtitles = (pm: PlaybackManagerExtended, player: unknown) => {
        const source = pm.currentMediaSource?.(player);
        const streams = (source?.MediaStreams || []).filter(s => s.Type === 'Subtitle');
        if (streams.length === 0) {
            ui.showToast('No subtitles');
            return;
        }

        const item = pm.currentItem?.(player) || null;
        const nid = item?.Id ? normalizeId(item.Id) : '';
        const currentIdx = typeof pm.getSubtitleStreamIndex === 'function' ?
            pm.getSubtitleStreamIndex(player) :
            -1;

        if (currentIdx >= 0 && nid) {
            rememberedSubByItemId.set(nid, currentIdx);
        }

        const remembered = nid ? rememberedSubByItemId.get(nid) : undefined;
        const decision = pickSubtitleToggleTarget(streams, currentIdx, remembered);
        if (!decision) {
            return;
        }

        pm.setSubtitleStreamIndex?.(decision.nextIndex, player);
        ui.showToast(decision.label);
    };

    const restoreSavedRate = () => {
        if (holdTimer) {
            window.clearTimeout(holdTimer);
            holdTimer = 0;
        }
        if (!holdActive) {
            return;
        }
        holdActive = false;
        ui.setSpeedVisible(false);

        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        const rate = Number.isFinite(savedPlaybackRate) && savedPlaybackRate > 0 ? savedPlaybackRate : 1;
        try {
            if (player && typeof pm.setPlaybackRate === 'function') {
                pm.setPlaybackRate(rate, player);
            }
        } catch {
            // Ignore player rate failure
        }
        const video = getActiveVideoElement();
        if (video && Math.abs(video.playbackRate - rate) > 0.01) {
            video.playbackRate = rate;
        }
    };

    const activateDoubleSpeed = () => {
        holdTimer = 0;
        const osd = getVisibleVideoOsd();
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        if (!osd || !isPlayingVideoSafe(pm, player)) {
            return;
        }

        const video = getActiveVideoElement();
        let currentRate = 1;
        try {
            const pmRate = pm.getPlaybackRate?.(player);
            if (typeof pmRate === 'number' && Number.isFinite(pmRate) && pmRate > 0) {
                currentRate = pmRate;
            } else if (video && Number.isFinite(video.playbackRate) && video.playbackRate > 0) {
                currentRate = video.playbackRate;
            }
        } catch {
            currentRate = 1;
        }

        savedPlaybackRate = currentRate;
        holdActive = true;
        suppressNextClick = true;

        try {
            if (typeof pm.setPlaybackRate === 'function') {
                pm.setPlaybackRate(DOUBLE_SPEED_RATE, player);
            }
        } catch {
            // Fallback handled below
        }
        if (video && video.playbackRate !== DOUBLE_SPEED_RATE) {
            video.playbackRate = DOUBLE_SPEED_RATE;
        }
        ui.setSpeedVisible(true);
    };

    const scheduleSuppressClear = () => {
        if (suppressClearTimer) {
            window.clearTimeout(suppressClearTimer);
        }
        suppressClearTimer = window.setTimeout(() => {
            suppressNextClick = false;
            suppressClearTimer = 0;
        }, 250);
    };

    const onPointerDown = (e: PointerEvent) => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || hasOpenDialog()) {
            return;
        }
        const osd = getVisibleVideoOsd();
        if (!osd) {
            return;
        }
        const target = e.target instanceof HTMLElement ? e.target : null;
        if (!target || target.closest(CONTROL_EXCLUSION_SELECTOR)) {
            return;
        }

        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        if (!isPlayingVideoSafe(pm, player)) {
            return;
        }

        holdStartX = e.clientX;
        holdStartY = e.clientY;
        if (holdTimer) {
            window.clearTimeout(holdTimer);
        }
        holdTimer = window.setTimeout(activateDoubleSpeed, HOLD_SPEED_DELAY_MS);
    };

    const onPointerMove = (e: PointerEvent) => {
        if (!holdTimer) {
            return;
        }
        const dist = Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY);
        if (dist > HOLD_MOVE_THRESHOLD_PX) {
            window.clearTimeout(holdTimer);
            holdTimer = 0;
        }
    };

    const onPointerRelease = () => {
        const wasActive = holdActive;
        restoreSavedRate();
        if (wasActive) {
            scheduleSuppressClear();
        }
    };

    const onClickCapture = (e: MouseEvent) => {
        if (!suppressNextClick) {
            return;
        }
        suppressNextClick = false;
        if (suppressClearTimer) {
            window.clearTimeout(suppressClearTimer);
            suppressClearTimer = 0;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    };

    const handleDigitShortcut = (code: string, pm: PlaybackManagerExtended, player: unknown): boolean => {
        if (code.length !== 6 || !code.startsWith('Digit')) {
            return false;
        }
        const digit = parseInt(code.charAt(5), 10);
        if (Number.isNaN(digit) || digit < 0 || digit > 9) {
            return false;
        }
        const pct = digit * 10;
        pm.seekPercent?.(pct, player);
        ui.showToast(`${pct}%`);
        return true;
    };

    const RELATIVE_SEEK_SECONDS: Record<string, number> = {
        KeyJ: -10,
        KeyL: 10,
        ArrowLeft: -5,
        ArrowRight: 5
    };

    const SHIFT_CHAPTER_KEYS: Record<string, 'prev' | 'next'> = {
        ArrowLeft: 'prev',
        ArrowRight: 'next'
    };

    const UNSHIFTED_CHAPTER_KEYS: Record<string, 'prev' | 'next'> = {
        BracketLeft: 'prev',
        BracketRight: 'next'
    };

    const swallowKey = (e: KeyboardEvent) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    };

    const handleOsdKeyDown = (e: KeyboardEvent, pm: PlaybackManagerExtended, player: unknown) => {
        const code = e.code;

        if (!e.shiftKey && Object.prototype.hasOwnProperty.call(RELATIVE_SEEK_SECONDS, code)) {
            swallowKey(e);
            seekRelativeSeconds(pm, player, RELATIVE_SEEK_SECONDS[code]);
            return;
        }
        if (e.repeat) {
            return;
        }

        const chapterMap = e.shiftKey ? SHIFT_CHAPTER_KEYS : UNSHIFTED_CHAPTER_KEYS;
        const chapterDir = Object.prototype.hasOwnProperty.call(chapterMap, code) ?
            chapterMap[code] :
            null;
        if (chapterDir) {
            swallowKey(e);
            void jumpChapter(pm, player, chapterDir);
            return;
        }
        if (e.shiftKey) {
            return;
        }
        if (code === 'KeyC') {
            swallowKey(e);
            toggleSubtitles(pm, player);
            return;
        }
        if (handleDigitShortcut(code, pm, player)) {
            swallowKey(e);
        }
    };

    const onKeyDownCapture = (e: KeyboardEvent) => {
        if (e.ctrlKey || e.metaKey || e.altKey || hasOpenDialog() || isEditableTarget(e.target)) {
            return;
        }

        if (!e.shiftKey && e.code === 'KeyI' && !e.repeat) {
            if (getVisibleVideoOsd() || isMiniPlayerActive()) {
                if (toggleMiniPlayer()) {
                    swallowKey(e);
                }
            }
            return;
        }

        const osd = getVisibleVideoOsd();
        if (!osd) {
            return;
        }

        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        if (!isPlayingVideoSafe(pm, player)) {
            return;
        }

        handleOsdKeyDown(e, pm, player);
    };

    const onVisibilityChange = () => {
        if (document.hidden) {
            restoreSavedRate();
        }
    };

    window.addEventListener('keydown', onKeyDownCapture, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerRelease, true);
    window.addEventListener('pointercancel', onPointerRelease, true);
    window.addEventListener('click', onClickCapture, true);
    window.addEventListener('blur', onPointerRelease);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
        restoreSavedRate();
        if (suppressClearTimer) {
            window.clearTimeout(suppressClearTimer);
            suppressClearTimer = 0;
        }
        ui.destroy();
        window.removeEventListener('keydown', onKeyDownCapture, true);
        window.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('pointerup', onPointerRelease, true);
        window.removeEventListener('pointercancel', onPointerRelease, true);
        window.removeEventListener('click', onClickCapture, true);
        window.removeEventListener('blur', onPointerRelease);
        document.removeEventListener('visibilitychange', onVisibilityChange);
    };
}
