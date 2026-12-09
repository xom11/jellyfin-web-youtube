import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { SortOrder } from '@jellyfin/sdk/lib/generated-client/models/sort-order';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';

import { playbackManager } from 'components/playback/playbackmanager';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import { history as routerHistory } from 'RootAppRouter';
import Events from 'utils/events';

import { getCachedYouTubeConfig, subscribeYouTubeConfig } from '../config';
import { isMiniPlayerActive } from '../miniPlayerBus';
import { isNativeAndroidShell, isVideoRoute, normalizeId } from '../utils/platform';
import {
    DEFAULT_SHORTS_QUEUE_LIMIT,
    isExplicitShortSourceItem,
    isJellyfinItemShort,
    mergeAndSortShorts,
    SHORT_MAX_ASPECT_RATIO
} from '../utils/shorts';
import {
    buildSiblingQueueTail,
    computeDragTranslation,
    computeSwipeVelocityPxPerSec,
    isNearEndOfShort,
    isPointInCenterSwipeZone,
    resolveShortsEndAction,
    resolveSwipeAxis,
    resolveSwipeHintState,
    resolveSwipeOutcome,
    type ShortsEndMode,
    type SwipeAxis,
    type SwipeHintState
} from '../utils/shortsPlayer';
import { createShortsWheelController, type ShortNavDirection } from '../utils/shortsWheel';
import { isVietnameseLocale } from '../utils/videoFeed';

import './ShortsWebPlayerController.scss';

const LOOP_STORAGE_KEY = 'jfYtWebShortsLoop';
const NAV_COOLDOWN_MS = 260;
const TAP_MAX_DURATION_MS = 350;
const TAP_MAX_MOVE_PX = 10;
const TOAST_DURATION_MS = 1250;
const DRAG_RESET_DURATION_MS = 200;
const DRAG_COMMIT_ANIM_MS = 140;
const SVG_NS = 'http://www.w3.org/2000/svg';
const LOOP_ICON_PATH = 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z';
const AUTO_NEXT_ICON_PATH = 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z';

let webShortsActive = false;

/**
 * Returns whether the Web Shorts player controller is currently active for a Short video.
 */
export function isShortsWebPlayerActive(): boolean {
    return webShortsActive;
}

interface ShortsQueueItem extends BaseItemDto {
    playOptions?: {
        fullscreen?: boolean;
        startPositionTicks?: number;
        mediaSourceId?: string;
    };
}

interface ShortsPlaybackManager {
    getCurrentPlayer?: () => unknown;
    currentItem?: (player?: unknown) => BaseItemDto | null;
    isPlayingVideo?: (player?: unknown) => boolean;
    getPlaylist?: (player?: unknown) => Promise<ShortsQueueItem[]>;
    getCurrentPlaylistIndex?: (player?: unknown) => number;
    nextTrack?: (player?: unknown) => void;
    previousTrack?: (player?: unknown) => void;
    queue?: (options: { items: ShortsQueueItem[] }, player?: unknown) => Promise<void> | void;
    getPlaybackRate?: (player?: unknown) => number;
    setPlaybackRate?: (rate: number, player?: unknown) => void;
}

interface NavigateOptions {
    fromWheel?: boolean;
    bypassCooldown?: boolean;
}

interface GestureState {
    active: boolean;
    source: 'pointer' | 'touch' | null;
    pointerId: number | null;
    startX: number;
    startY: number;
    lastY: number;
    startTs: number;
    lastTs: number;
    velocityY: number;
    axis: SwipeAxis;
    target: Element | null;
    suppressedPointerDown: boolean;
}

const CONTROL_EXCLUSION = [
    '.videoOsdBottom',
    '.osdHeader',
    '.osdTimeText',
    '.jf-ch-drawer',
    '.jf-ch-backdrop',
    '.jf-ch-pill',
    '.jf-ch-pill-row',
    '.jf-web-shorts-rail',
    '.dialogContainer',
    '.actionSheet',
    '.upNextContainer',
    '.mdl-slider',
    '.sliderContainer',
    'button',
    'a',
    'input',
    'select',
    'textarea'
].join(', ');

const SIBLING_ITEM_FIELDS: ItemFields[] = [
    ItemFields.Path,
    ItemFields.DateCreated,
    ItemFields.Width,
    ItemFields.Height,
    ItemFields.PrimaryImageAspectRatio,
    ItemFields.ParentId,
    ItemFields.MediaSources
];

function getPm(): ShortsPlaybackManager {
    return playbackManager as unknown as ShortsPlaybackManager;
}

function isPlayerPlayingVideo(pm: ShortsPlaybackManager, player: unknown): boolean {
    if (!player) {
        return false;
    }
    try {
        return Boolean(pm.isPlayingVideo?.(player));
    } catch {
        return false;
    }
}

function getCurrentItemSafe(pm: ShortsPlaybackManager, player: unknown): BaseItemDto | null {
    if (!player) {
        return null;
    }
    try {
        return pm.currentItem?.(player) || null;
    } catch {
        return null;
    }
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

function getActiveVideoContainer(): HTMLElement | null {
    return document.querySelector<HTMLElement>('.videoPlayerContainer');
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

function setIconPath(svg: SVGSVGElement, pathData: string): void {
    const path = svg.querySelector('path');
    if (path) {
        path.setAttribute('d', pathData);
    }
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

function stampStartFromZero(item: ShortsQueueItem | null | undefined, serverId?: string): void {
    if (!item) {
        return;
    }
    if (!item.ServerId && serverId) {
        item.ServerId = serverId;
    }
    item.playOptions = {
        fullscreen: true,
        ...item.playOptions,
        startPositionTicks: 0
    };
}

function getSwipeHintText(state: SwipeHintState, isVi: boolean): string {
    switch (state) {
        case 'drag-next':
            return isVi ? 'Vu\u1ed1t l\u00ean \u0111\u1ec3 xem Short ti\u1ebfp theo' : 'Swipe up for next Short';
        case 'release-next':
            return isVi ? 'Th\u1ea3 \u0111\u1ec3 xem Short ti\u1ebfp theo' : 'Release for next Short';
        case 'boundary-last':
            return isVi ? '\u0110\u00e3 \u1edf Short cu\u1ed1i c\u00f9ng' : 'Already at last Short';
        case 'drag-prev':
            return isVi ? 'Vu\u1ed1t xu\u1ed1ng \u0111\u1ec3 xem Short tr\u01b0\u1edbc' : 'Swipe down for previous Short';
        case 'release-prev':
            return isVi ? 'Th\u1ea3 \u0111\u1ec3 xem Short tr\u01b0\u1edbc' : 'Release for previous Short';
        case 'boundary-first':
            return isVi ? '\u0110\u00e3 \u1edf Short \u0111\u1ea7u ti\u00ean' : 'Already at first Short';
        default:
            return '';
    }
}

function replayTouchTapOnTarget(target: Element | null, clientX: number, clientY: number): void {
    const dispatchTarget = target && document.contains(target) ?
        target :
        document.getElementById('videoOsdPage');
    if (!dispatchTarget) {
        return;
    }
    if (typeof window.PointerEvent === 'function') {
        dispatchTarget.dispatchEvent(new window.PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            pointerType: 'touch',
            clientX,
            clientY,
            isPrimary: true
        }));
    } else {
        dispatchTarget.dispatchEvent(new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            clientX,
            clientY
        }));
    }
}

interface SiblingQueryContext {
    libraryApi: ReturnType<typeof getLibraryApi>;
    userId: string;
}

async function querySiblingItems(
    ctx: SiblingQueryContext,
    parentId: string | undefined,
    recursive: boolean,
    limit: number
): Promise<BaseItemDto[]> {
    const res = await ctx.libraryApi.getItems({
        userId: ctx.userId,
        parentId,
        recursive,
        includeItemTypes: [
            BaseItemKind.Video,
            BaseItemKind.Movie,
            BaseItemKind.Episode
        ],
        sortBy: [ItemSortBy.DateCreated, ItemSortBy.SortName],
        sortOrder: [SortOrder.Descending],
        fields: SIBLING_ITEM_FIELDS,
        enableUserData: true,
        limit
    });
    return res.data.Items || [];
}

function filterShortCandidates(raw: BaseItemDto[], isExplicit: boolean): ShortsQueueItem[] {
    return raw.filter(entry => (isExplicit ? isExplicitShortSourceItem(entry) : isJellyfinItemShort(entry)));
}

async function collectSiblingShortLists(
    ctx: SiblingQueryContext,
    item: BaseItemDto,
    explicitSourceIds: Set<string>
): Promise<ShortsQueueItem[][]> {
    if (item.ParentId) {
        const isParentExplicit = explicitSourceIds.has(normalizeId(item.ParentId));
        const direct = filterShortCandidates(await querySiblingItems(ctx, item.ParentId, false, 200), isParentExplicit);
        if (direct.length > 1) {
            return [direct];
        }
    }

    if (explicitSourceIds.size > 0) {
        const lists: ShortsQueueItem[][] = [];
        for (const srcId of explicitSourceIds) {
            const items = filterShortCandidates(await querySiblingItems(ctx, srcId, true, 150), true);
            if (items.length > 0) {
                lists.push(items);
            }
        }
        if (lists.length > 0) {
            return lists;
        }
    }

    const fallback = filterShortCandidates(await querySiblingItems(ctx, undefined, true, 150), false);
    return fallback.length > 0 ? [fallback] : [];
}

async function fetchSiblingShortsForItem(item: BaseItemDto): Promise<ShortsQueueItem[]> {
    const apiClient = ServerConnections.currentApiClient?.();
    const serverId = item.ServerId || apiClient?.serverId?.();
    const api = serverId ? ServerConnections.getApi?.(serverId) : undefined;
    const userId = apiClient?.getCurrentUserId?.();
    if (!api || !userId || !item.Id) {
        return [];
    }

    const ctx: SiblingQueryContext = {
        libraryApi: getLibraryApi(api),
        userId
    };
    const explicitSourceIds = new Set(getCachedYouTubeConfig().shorts?.sourceLibraryIds || []);
    const collectedLists = await collectSiblingShortLists(ctx, item, explicitSourceIds);

    const merged = mergeAndSortShorts(collectedLists);
    const tail = buildSiblingQueueTail(merged, item.Id, DEFAULT_SHORTS_QUEUE_LIMIT - 1);
    for (const entry of tail) {
        stampStartFromZero(entry, serverId);
    }
    return tail;
}

/**
 * Mounts YouTube Shorts keyboard/wheel/center-swipe navigation, Auto-next/Loop mode toggle,
 * sibling queue enrichment, and speed controls on Web video OSD.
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
    let playlistItems: ShortsQueueItem[] = [];
    let currentItemId = '';
    let lastNavAt = 0;
    let transitioningUntil = 0;
    let autoAdvancedForKey = '';
    let boundVideo: HTMLVideoElement | null = null;
    let draggedContainer: HTMLElement | null = null;
    let dragResetTimer = 0;
    let toastTimer = 0;
    let replayingTap = false;
    let siblingInFlightId = '';
    let siblingToken = 0;
    const siblingAttemptedIds = new Set<string>();
    const refreshTimers: number[] = [];
    const wheelController = createShortsWheelController();

    const gesture: GestureState = {
        active: false,
        source: null,
        pointerId: null,
        startX: 0,
        startY: 0,
        lastY: 0,
        startTs: 0,
        lastTs: 0,
        velocityY: 0,
        axis: 'none',
        target: null,
        suppressedPointerDown: false
    };

    const getEndMode = (): ShortsEndMode => (loopEnabled ? 'loop' : 'auto-next');
    const hasPreviousShort = (): boolean => queueIndex > 0;
    const hasNextShort = (): boolean => queueLength > 1 && queueIndex < queueLength - 1;

    const clearRefreshTimers = () => {
        while (refreshTimers.length > 0) {
            const id = refreshTimers.pop();
            if (id !== undefined) {
                window.clearTimeout(id);
            }
        }
    };

    const clearDragResetTimer = () => {
        if (dragResetTimer) {
            window.clearTimeout(dragResetTimer);
            dragResetTimer = 0;
        }
    };

    const resetVideoDragTransform = (animate: boolean) => {
        clearDragResetTimer();
        const container = draggedContainer || getActiveVideoContainer();
        if (!container) {
            draggedContainer = null;
            return;
        }

        if (animate) {
            container.style.transition = `transform ${DRAG_RESET_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
            container.style.transform = 'translate3d(0, 0, 0)';
            dragResetTimer = window.setTimeout(() => {
                container.style.transition = '';
                container.style.transform = '';
                draggedContainer = null;
                dragResetTimer = 0;
            }, DRAG_RESET_DURATION_MS + 20);
        } else {
            container.style.transition = '';
            container.style.transform = '';
            draggedContainer = null;
        }
    };

    const applyVideoDragTransform = (translationY: number, animate: boolean) => {
        clearDragResetTimer();
        const container = getActiveVideoContainer() || boundVideo?.parentElement || null;
        if (!(container instanceof HTMLElement)) {
            return;
        }
        draggedContainer = container;
        container.style.transition = animate ?
            `transform ${DRAG_COMMIT_ANIM_MS}ms cubic-bezier(0.22, 1, 0.36, 1)` :
            'none';
        container.style.transform = `translate3d(0, ${Math.round(translationY)}px, 0)`;
    };

    const setActive = (next: boolean) => {
        active = next;
        webShortsActive = next;
        if (document.body) {
            document.body.classList.toggle('jf-web-shorts-active', next);
        }
        if (!next) {
            resetVideoDragTransform(false);
        }
    };

    const isTransitioningShort = () => Date.now() < transitioningUntil && isVideoRoute();

    const rail = document.createElement('div');
    rail.className = 'jf-web-shorts-rail is-hidden';

    const swipeHintEl = document.createElement('div');
    swipeHintEl.className = 'jf-web-shorts-swipe-hint';
    swipeHintEl.setAttribute('aria-live', 'polite');

    const toastEl = document.createElement('div');
    toastEl.className = 'jf-web-shorts-toast';
    toastEl.setAttribute('aria-live', 'polite');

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
    loopBtn.className = 'jf-web-shorts-btn jf-web-shorts-mode-btn';
    const modeIconSvg = createIconSvg(loopEnabled ? LOOP_ICON_PATH : AUTO_NEXT_ICON_PATH, 17);
    const modeLabelEl = document.createElement('span');
    modeLabelEl.className = 'jf-web-shorts-mode-label';
    loopBtn.appendChild(modeIconSvg);
    loopBtn.appendChild(modeLabelEl);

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

    const ensureOverlayMounted = () => {
        if (!document.body) {
            return;
        }
        if (!document.body.contains(rail)) {
            document.body.appendChild(rail);
        }
        if (!document.body.contains(swipeHintEl)) {
            document.body.appendChild(swipeHintEl);
        }
        if (!document.body.contains(toastEl)) {
            document.body.appendChild(toastEl);
        }
    };

    const hideSwipeHint = () => {
        swipeHintEl.classList.remove('is-visible', 'is-ready', 'is-boundary');
    };

    const updateSwipeHint = (state: SwipeHintState) => {
        if (!state) {
            hideSwipeHint();
            return;
        }
        ensureOverlayMounted();
        swipeHintEl.textContent = getSwipeHintText(state, isVietnameseLocale());
        swipeHintEl.classList.add('is-visible');
        swipeHintEl.classList.toggle('is-ready', state === 'release-next' || state === 'release-prev');
        swipeHintEl.classList.toggle('is-boundary', state === 'boundary-first' || state === 'boundary-last');
    };

    const showToast = (text: string) => {
        if (!text) {
            return;
        }
        ensureOverlayMounted();
        toastEl.textContent = text;
        toastEl.classList.add('is-visible');
        if (toastTimer) {
            window.clearTimeout(toastTimer);
        }
        toastTimer = window.setTimeout(() => {
            toastEl.classList.remove('is-visible');
            toastTimer = 0;
        }, TOAST_DURATION_MS);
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

    const syncVideoLoopAttribute = () => {
        if (!boundVideo) {
            return;
        }
        // Enable native loop only when Loop mode is active; Auto-next uses ended-capture + timeupdate
        // so last-clip fallback and HLS.js transitions remain deterministic.
        boundVideo.loop = active && loopEnabled;
    };

    const updateModeButtonUi = () => {
        const isVi = isVietnameseLocale();
        const mode = getEndMode();
        const isLoop = mode === 'loop';
        setIconPath(modeIconSvg, isLoop ? LOOP_ICON_PATH : AUTO_NEXT_ICON_PATH);
        if (isLoop) {
            modeLabelEl.textContent = isVi ? 'L\u1eb7p' : 'Loop';
        } else {
            modeLabelEl.textContent = isVi ? 'T\u1ef1 chuy\u1ec3n' : 'Auto-next';
        }
        loopBtn.dataset.shortsMode = mode;
        loopBtn.classList.toggle('is-active', isLoop);
        loopBtn.classList.toggle('is-auto-next', !isLoop);
        loopBtn.setAttribute('aria-pressed', String(!isLoop));

        let title: string;
        if (isLoop) {
            title = isVi ?
                'Ch\u1ebf \u0111\u1ed9 L\u1eb7p Short (b\u1ea5m \u0111\u1ec3 chuy\u1ec3n sang T\u1ef1 chuy\u1ec3n ti\u1ebfp)' :
                'Loop Short mode (click to switch to Auto-next)';
        } else {
            title = isVi ?
                'Ch\u1ebf \u0111\u1ed9 T\u1ef1 chuy\u1ec3n ti\u1ebfp (b\u1ea5m \u0111\u1ec3 chuy\u1ec3n sang L\u1eb7p Short)' :
                'Auto-next mode (click to switch to Loop Short)';
        }
        loopBtn.title = title;
        loopBtn.setAttribute('aria-label', title);
    };

    const updateUi = () => {
        ensureOverlayMounted();
        syncTagAppearance();
        const shouldShow = active && !isMiniPlayerActive();
        rail.classList.toggle('is-hidden', !shouldShow);

        if (!shouldShow) {
            hideSwipeHint();
            return;
        }

        const safeLen = Math.max(1, queueLength);
        const safeIdx = Math.max(0, Math.min(safeLen - 1, queueIndex));
        counterEl.textContent = `${safeIdx + 1} / ${safeLen}`;
        prevBtn.disabled = safeIdx <= 0;
        nextBtn.disabled = safeIdx >= safeLen - 1;
        updateModeButtonUi();
        speedValBtn.textContent = formatRateLabel(getCurrentRate());
    };

    const restartCurrentVideo = (video: HTMLVideoElement, showLastClipNotice: boolean) => {
        try {
            video.currentTime = 0;
        } catch {
            // Ignore seek failure on unready media element
        }
        const playResult = video.play?.();
        if (playResult && typeof playResult.catch === 'function') {
            void playResult.catch(() => undefined);
        }
        if (showLastClipNotice) {
            const isVi = isVietnameseLocale();
            showToast(isVi ? '\u0110\u00e3 \u1edf Short cu\u1ed1i \u2014 t\u1ef1 l\u1eb7p l\u1ea1i' : 'Last Short \u2014 looping');
        }
    };

    const navigateShort = (direction: ShortNavDirection, options?: NavigateOptions): boolean => {
        if (!active && !isTransitioningShort()) {
            return false;
        }
        const now = Date.now();
        if (!options?.bypassCooldown && now - lastNavAt < NAV_COOLDOWN_MS) {
            return false;
        }
        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        if (!player) {
            return false;
        }

        if (direction === 'prev' && !hasPreviousShort()) {
            return false;
        }
        if (direction === 'next' && !hasNextShort()) {
            return false;
        }

        const targetIndex = direction === 'prev' ?
            Math.max(0, queueIndex - 1) :
            Math.min(Math.max(0, queueLength - 1), queueIndex + 1);
        stampStartFromZero(playlistItems[targetIndex]);

        lastNavAt = now;
        transitioningUntil = now + 2500;
        queueIndex = targetIndex;
        updateUi();

        if (direction === 'prev') {
            pm.previousTrack?.(player);
        } else {
            pm.nextTrack?.(player);
        }

        if (!options?.fromWheel) {
            wheelController.reset();
        }
        return true;
    };

    const getClipAdvanceKey = (video: HTMLVideoElement): string => (
        currentItemId || video.currentSrc || `short-${queueIndex}`
    );

    const triggerAutoAdvance = (video: HTMLVideoElement, fromEnded: boolean): boolean => {
        const key = getClipAdvanceKey(video);
        if (autoAdvancedForKey === key) {
            return true;
        }
        autoAdvancedForKey = key;
        if (navigateShort('next', { bypassCooldown: fromEnded })) {
            if (!fromEnded) {
                video.pause();
            }
            return true;
        }
        autoAdvancedForKey = '';
        return false;
    };

    const onVideoTimeUpdate = () => {
        if (!active || !boundVideo) {
            return;
        }
        syncVideoLoopAttribute();
        const action = resolveShortsEndAction({
            mode: getEndMode(),
            hasNext: hasNextShort()
        });
        if (action !== 'auto-next') {
            return;
        }
        if (isNearEndOfShort(boundVideo.currentTime, boundVideo.duration, getCurrentRate())) {
            triggerAutoAdvance(boundVideo, false);
        }
    };

    const onVideoEndedCapture = (e: globalThis.Event) => {
        if (!active || !boundVideo || e.target !== boundVideo) {
            return;
        }

        // Intercept before HtmlVideoPlayer.onEnded so Jellyfin does not tear down the video element,
        // race with EnableNextEpisodeAutoPlay, or close the player via appRouter.back().
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        // Already advancing away from this clip via timeupdate; do not double-advance or replay it.
        if (autoAdvancedForKey && autoAdvancedForKey === getClipAdvanceKey(boundVideo)) {
            return;
        }

        const action = resolveShortsEndAction({
            mode: getEndMode(),
            hasNext: hasNextShort()
        });

        if (action === 'loop') {
            restartCurrentVideo(boundVideo, !loopEnabled && !hasNextShort());
            return;
        }

        if (!triggerAutoAdvance(boundVideo, true)) {
            restartCurrentVideo(boundVideo, false);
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
            syncVideoLoopAttribute();
            return;
        }
        unbindVideo();
        if (!video) {
            return;
        }
        boundVideo = video;
        syncVideoLoopAttribute();
        boundVideo.addEventListener('timeupdate', onVideoTimeUpdate);
        boundVideo.addEventListener('loadedmetadata', onVideoLoadedMeta);
    };

    const maybePopulateSiblingQueue = (player: unknown, item: BaseItemDto | null) => {
        const pm = getPm();
        const normId = normalizeId(item?.Id);
        if (
            !active
            || !isVideoRoute()
            || !item?.Id
            || !normId
            || queueLength > 1
            || typeof pm.queue !== 'function'
            || siblingAttemptedIds.has(normId)
            || siblingInFlightId === normId
        ) {
            return;
        }

        siblingAttemptedIds.add(normId);
        siblingInFlightId = normId;
        const token = ++siblingToken;

        void fetchSiblingShortsForItem(item).then(async (tail) => {
            if (siblingInFlightId === normId) {
                siblingInFlightId = '';
            }
            if (token !== siblingToken || tail.length === 0 || !active || !isVideoRoute()) {
                return;
            }
            if (pm.getCurrentPlayer?.() !== player) {
                return;
            }
            const liveItem = getCurrentItemSafe(pm, player);
            if (normalizeId(liveItem?.Id) !== normId) {
                return;
            }
            const livePlaylist = typeof pm.getPlaylist === 'function' ?
                await pm.getPlaylist(player).catch(() => []) :
                [];
            if (Array.isArray(livePlaylist) && livePlaylist.length > 1) {
                return;
            }

            await pm.queue?.({ items: tail }, player);
            if (token !== siblingToken || !active || pm.getCurrentPlayer?.() !== player) {
                return;
            }
            refreshPlaybackState();
        }).catch(() => {
            if (siblingInFlightId === normId) {
                siblingInFlightId = '';
            }
        });
    };

    const refreshPlaybackState = () => {
        if (!isVideoRoute()) {
            transitioningUntil = 0;
            setActive(false);
            wheelController.reset();
            queueIndex = 0;
            queueLength = 0;
            playlistItems = [];
            currentItemId = '';
            siblingInFlightId = '';
            siblingToken++;
            siblingAttemptedIds.clear();
            unbindVideo();
            updateUi();
            return;
        }

        const pm = getPm();
        const player = pm.getCurrentPlayer?.();
        const video = getActiveVideoElement();
        const playingVideo = isPlayerPlayingVideo(pm, player);

        if (!playingVideo) {
            if (isTransitioningShort()) {
                updateUi();
                return;
            }
            setActive(false);
            wheelController.reset();
            queueIndex = 0;
            queueLength = 0;
            playlistItems = [];
            currentItemId = '';
            unbindVideo();
            updateUi();
            return;
        }

        const item = getCurrentItemSafe(pm, player);
        const isShort = isPlaybackShort(item, video);
        if (isShort) {
            transitioningUntil = 0;
            currentItemId = normalizeId(item?.Id);
            setActive(true);
        } else if (item || !isTransitioningShort()) {
            transitioningUntil = 0;
            currentItemId = '';
            setActive(false);
            wheelController.reset();
        }
        bindVideo(video);

        if (active && typeof pm.getPlaylist === 'function') {
            void pm.getPlaylist(player).then((list) => {
                const safeList = Array.isArray(list) ? list : [];
                playlistItems = safeList;
                for (const entry of safeList) {
                    if (isJellyfinItemShort(entry)) {
                        stampStartFromZero(entry);
                    }
                }
                queueLength = Math.max(1, safeList.length);
                const rawIdx = pm.getCurrentPlaylistIndex?.(player);
                queueIndex = typeof rawIdx === 'number' && rawIdx >= 0 ? rawIdx : 0;
                syncVideoLoopAttribute();
                updateUi();
                if (queueLength <= 1) {
                    maybePopulateSiblingQueue(player, item);
                }
            }).catch(() => {
                playlistItems = [];
                queueLength = 1;
                queueIndex = 0;
                syncVideoLoopAttribute();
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

    const scheduleDeferredRefresh = () => {
        clearRefreshTimers();
        refreshTimers.push(
            window.setTimeout(refreshPlaybackState, 0),
            window.setTimeout(refreshPlaybackState, 80),
            window.setTimeout(refreshPlaybackState, 280)
        );
    };

    const clearGestureState = () => {
        gesture.active = false;
        gesture.source = null;
        gesture.pointerId = null;
        gesture.axis = 'none';
        gesture.target = null;
        gesture.suppressedPointerDown = false;
        gesture.velocityY = 0;
    };

    const beginGesture = (
        source: 'pointer' | 'touch',
        clientX: number,
        clientY: number,
        target: Element | null,
        pointerId: number | null
    ): boolean => {
        if (
            (!active && !isTransitioningShort())
            || isMiniPlayerActive()
            || hasOpenDialog()
            || !target
            || !target.closest('#videoOsdPage, .videoPlayerContainer')
            || target.closest(CONTROL_EXCLUSION)
        ) {
            return false;
        }

        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        if (!isPointInCenterSwipeZone(clientX, clientY, vw, vh)) {
            return false;
        }

        clearDragResetTimer();
        const now = Date.now();
        gesture.active = true;
        gesture.source = source;
        gesture.pointerId = pointerId;
        gesture.startX = clientX;
        gesture.startY = clientY;
        gesture.lastY = clientY;
        gesture.startTs = now;
        gesture.lastTs = now;
        gesture.velocityY = 0;
        gesture.axis = 'none';
        gesture.target = target;
        gesture.suppressedPointerDown = false;
        return true;
    };

    const updateGestureMove = (clientX: number, clientY: number) => {
        if (!gesture.active) {
            return;
        }

        const now = Date.now();
        const dt = now - gesture.lastTs;
        if (dt > 0) {
            gesture.velocityY = computeSwipeVelocityPxPerSec(clientY - gesture.lastY, dt);
            gesture.lastY = clientY;
            gesture.lastTs = now;
        }

        const dx = clientX - gesture.startX;
        const dy = clientY - gesture.startY;
        if (gesture.axis === 'none') {
            gesture.axis = resolveSwipeAxis(dx, dy);
        }

        if (gesture.axis !== 'vertical') {
            return;
        }

        const vh = window.innerHeight || 800;
        const translation = computeDragTranslation(dy, vh, hasPreviousShort(), hasNextShort());
        applyVideoDragTransform(translation, false);
        updateSwipeHint(resolveSwipeHintState(dy, vh, hasPreviousShort(), hasNextShort()));
    };

    const finishGesture = (committedEnd: boolean, clientX: number, clientY: number) => {
        if (!gesture.active) {
            return;
        }

        const dx = clientX - gesture.startX;
        const dy = clientY - gesture.startY;
        const elapsed = Date.now() - gesture.startTs;
        const { axis, target, suppressedPointerDown, velocityY } = gesture;
        clearGestureState();
        hideSwipeHint();

        if (axis === 'vertical') {
            const vh = window.innerHeight || 800;
            const outcome = committedEnd ?
                resolveSwipeOutcome(dy, velocityY, vh, hasPreviousShort(), hasNextShort()) :
                'cancel';

            if (outcome === 'next' || outcome === 'prev') {
                const slideOutY = outcome === 'next' ? -vh * 0.16 : vh * 0.16;
                applyVideoDragTransform(slideOutY, true);
                dragResetTimer = window.setTimeout(() => {
                    resetVideoDragTransform(false);
                }, DRAG_COMMIT_ANIM_MS + 40);
                navigateShort(outcome);
                return;
            }

            resetVideoDragTransform(true);
            return;
        }

        resetVideoDragTransform(false);

        // If pointerdown was intercepted to prevent OSD flicker on swipe,
        // replay a quick unmoved tap so single-tap still toggles the Video OSD normally.
        if (
            committedEnd
            && suppressedPointerDown
            && axis === 'none'
            && elapsed <= TAP_MAX_DURATION_MS
            && Math.hypot(dx, dy) < TAP_MAX_MOVE_PX
        ) {
            replayingTap = true;
            try {
                replayTouchTapOnTarget(target, clientX, clientY);
            } finally {
                replayingTap = false;
            }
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
        syncVideoLoopAttribute();
        updateUi();
        const isVi = isVietnameseLocale();
        let toastText: string;
        if (loopEnabled) {
            toastText = isVi ? 'L\u1eb7p l\u1ea1i Short: B\u1eacT' : 'Loop Short: ON';
        } else {
            toastText = isVi ? 'T\u1ef1 chuy\u1ec3n ti\u1ebfp: B\u1eacT' : 'Auto-next: ON';
        }
        showToast(toastText);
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
            navigateShort(dir, { fromWheel: true });
        }
    };

    const onPointerDownCapture = (e: PointerEvent) => {
        if (replayingTap || e.isPrimary === false) {
            return;
        }
        if (e.pointerType !== 'touch' && e.pointerType !== 'pen') {
            return;
        }
        const target = e.target instanceof Element ? e.target : null;
        if (beginGesture('pointer', e.clientX, e.clientY, target, e.pointerId)) {
            gesture.suppressedPointerDown = true;
            e.stopPropagation();
        }
    };

    const onPointerMoveCapture = (e: PointerEvent) => {
        if (!gesture.active || gesture.source !== 'pointer' || e.pointerId !== gesture.pointerId) {
            return;
        }
        updateGestureMove(e.clientX, e.clientY);
    };

    const onPointerEndCapture = (e: PointerEvent) => {
        if (!gesture.active || gesture.source !== 'pointer' || e.pointerId !== gesture.pointerId) {
            return;
        }
        finishGesture(e.type === 'pointerup', e.clientX, e.clientY);
    };

    const onTouchStart = (e: TouchEvent) => {
        if (e.touches.length !== 1) {
            if (gesture.active) {
                clearGestureState();
                hideSwipeHint();
                resetVideoDragTransform(true);
            }
            return;
        }
        if (gesture.active && gesture.source === 'pointer') {
            return;
        }
        const target = e.target instanceof Element ? e.target : null;
        const touch = e.touches[0];
        beginGesture('touch', touch.clientX, touch.clientY, target, null);
    };

    const onTouchMove = (e: TouchEvent) => {
        if (!gesture.active || e.touches.length !== 1) {
            return;
        }
        const touch = e.touches[0];
        if (gesture.source === 'touch') {
            updateGestureMove(touch.clientX, touch.clientY);
        }
        const dx = touch.clientX - gesture.startX;
        const dy = touch.clientY - gesture.startY;
        if (gesture.axis === 'vertical' || (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.2)) {
            e.preventDefault();
        }
    };

    const onTouchEnd = (e: TouchEvent) => {
        if (!gesture.active || gesture.source !== 'touch') {
            return;
        }
        const touch = e.changedTouches.length > 0 ? e.changedTouches[0] : null;
        finishGesture(
            e.type === 'touchend' && Boolean(touch),
            touch ? touch.clientX : gesture.startX,
            touch ? touch.clientY : gesture.startY
        );
    };

    const onPlaybackStart = () => {
        autoAdvancedForKey = '';
        resetVideoDragTransform(false);
        scheduleRefresh();
    };

    const onPlaybackStop = (_e: unknown, stopInfo?: { nextMediaType?: string }) => {
        autoAdvancedForKey = '';
        if (active && isVideoRoute() && stopInfo?.nextMediaType === 'Video') {
            transitioningUntil = Math.max(transitioningUntil, Date.now() + 2500);
        }
        scheduleDeferredRefresh();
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
    document.addEventListener('ended', onVideoEndedCapture, true);
    Events.on(playbackManager, 'playbackstart', onPlaybackStart);
    Events.on(playbackManager, 'playerchange', onPlaybackStart);
    Events.on(playbackManager, 'playbackstop', onPlaybackStop);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    window.addEventListener('pointerdown', onPointerDownCapture, true);
    window.addEventListener('pointermove', onPointerMoveCapture, true);
    window.addEventListener('pointerup', onPointerEndCapture, true);
    window.addEventListener('pointercancel', onPointerEndCapture, true);
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });

    refreshPlaybackState();

    return () => {
        clearRefreshTimers();
        clearDragResetTimer();
        if (toastTimer) {
            window.clearTimeout(toastTimer);
            toastTimer = 0;
        }
        siblingToken++;
        unlistenHistory();
        unsubscribeConfig();
        unbindVideo();
        resetVideoDragTransform(false);
        rail.remove();
        swipeHintEl.remove();
        toastEl.remove();
        setActive(false);
        Events.off(playbackManager, 'playbackstart', onPlaybackStart);
        Events.off(playbackManager, 'playerchange', onPlaybackStart);
        Events.off(playbackManager, 'playbackstop', onPlaybackStop);
        window.removeEventListener('hashchange', scheduleRefresh);
        window.removeEventListener('popstate', scheduleRefresh);
        window.removeEventListener('viewshow', scheduleRefresh);
        document.removeEventListener('viewbeforeshow', onViewBeforeShow, true);
        document.removeEventListener('ended', onVideoEndedCapture, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('wheel', onWheel, { capture: true });
        window.removeEventListener('pointerdown', onPointerDownCapture, true);
        window.removeEventListener('pointermove', onPointerMoveCapture, true);
        window.removeEventListener('pointerup', onPointerEndCapture, true);
        window.removeEventListener('pointercancel', onPointerEndCapture, true);
        window.removeEventListener('touchstart', onTouchStart);
        window.removeEventListener('touchmove', onTouchMove, { capture: true });
        window.removeEventListener('touchend', onTouchEnd);
        window.removeEventListener('touchcancel', onTouchEnd);
    };
}
