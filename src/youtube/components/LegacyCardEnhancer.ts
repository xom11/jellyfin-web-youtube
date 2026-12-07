import '../theme/youtube.scss';

import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { playbackManager } from 'components/playback/playbackmanager';
import { ServerConnections } from 'lib/jellyfin-apiclient';

import {
    type ShortFormatIcon,
    type YouTubeWebConfig,
    getCachedYouTubeConfig,
    hasYouTubeConfigLoaded,
    loadYouTubeConfig,
    subscribeYouTubeConfig
} from '../config';
import {
    type StatusFeedEntry,
    type StatusFeedState,
    formatStatusTooltip,
    getCachedStatusFeed,
    getItemStatusInfo,
    loadStatusFeed,
    resolveStatusPlatform,
    subscribeStatusFeed
} from '../statusFeed';
import { matchStatusKey } from '../utils/configMatcher';
import { getWatchProgress } from '../utils/formatting';
import { isJellyfinItem4K, normalizeId } from '../utils/platform';
import {
    buildShortsQueueWindow,
    isJellyfinItemShort,
    type VideoFormatFilterValue
} from '../utils/shorts';
import { isVietnameseLocale } from '../utils/videoFeed';

import { FormatFilterBar } from './FormatFilterBar';
import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';

const BATCH_LIMIT = 80;
const SCAN_DEBOUNCE_MS = 80;
const FLOATING_BAR_ID = 'jf-yt-floating-status-filter';
const SESSION_LIST_STATUS_KEY = 'jfYtListStatusFilter';
const SESSION_LIST_FORMAT_KEY = 'jfYtListFormatFilter';

const VIDEO_TYPES = ['Video', 'Movie', 'Episode', 'MusicVideo'];
const LIBRARY_ROUTE_PREFIXES = [
    '/list',
    '/homevideos',
    '/movies',
    '/tv',
    '/musicvideos',
    '/boxsets',
    '/playlists',
    '/mixed'
];

interface CachedItemMeta {
    is4K: boolean;
    isShort: boolean;
    path: string;
    pct: number;
}

const metadataCache = new Map<string, CachedItemMeta>();
const failedIds = new Set<string>();
const inFlightIds = new Set<string>();
const inFlightPromises = new Map<string, Promise<void>>();

let mountCount = 0;
let pendingPlayToken = 0;
let pendingClickNormId = '';
let currentConfig: YouTubeWebConfig = getCachedYouTubeConfig();
let currentFeed: StatusFeedState = getCachedStatusFeed();
let activeFilter: StatusFilterValue = readListFilter();
let activeFormatFilter: VideoFormatFilterValue = readListFormatFilter();
let scanTimer: number | null = null;
let pollTimer: number | null = null;
let polledFeedUrl = '';

let floatingContainer: HTMLElement | null = null;
let floatingRoot: Root | null = null;
let mutationObserver: MutationObserver | null = null;
let unsubConfig: (() => void) | null = null;
let unsubFeed: (() => void) | null = null;

function readListFilter(): StatusFilterValue {
    try {
        const stored = window.sessionStorage.getItem(SESSION_LIST_STATUS_KEY);
        if (stored === 'all' || stored === 'unpublished' || stored === 'published') {
            return stored;
        }
    } catch {
        // Ignore restricted storage
    }
    return 'all';
}

function writeListFilter(next: StatusFilterValue): void {
    try {
        window.sessionStorage.setItem(SESSION_LIST_STATUS_KEY, next);
    } catch {
        // Ignore restricted storage
    }
}

function readListFormatFilter(): VideoFormatFilterValue {
    try {
        const stored = window.sessionStorage.getItem(SESSION_LIST_FORMAT_KEY);
        if (stored === 'all' || stored === 'long' || stored === 'short') {
            return stored;
        }
    } catch {
        // Ignore restricted storage
    }
    return 'all';
}

function writeListFormatFilter(next: VideoFormatFilterValue): void {
    try {
        window.sessionStorage.setItem(SESSION_LIST_FORMAT_KEY, next);
    } catch {
        // Ignore restricted storage
    }
}

function getCurrentRoutePath(): string {
    const hash = window.location.hash || '';
    let path = hash.startsWith('#') ? hash.slice(1) : '';
    if (path.startsWith('!')) {
        path = path.slice(1);
    }
    if (!path) {
        path = window.location.pathname || '';
    }
    const queryIdx = path.indexOf('?');
    if (queryIdx !== -1) {
        path = path.slice(0, queryIdx);
    }
    return path.toLowerCase();
}

function isLibraryListRoute(): boolean {
    const path = getCurrentRoutePath();
    for (const prefix of LIBRARY_ROUTE_PREFIXES) {
        if (path === prefix || path.startsWith(`${prefix}/`)) {
            return true;
        }
    }
    return false;
}

function isVideoCardElement(card: Element): boolean {
    const isFolder = card.getAttribute('data-isfolder');
    if (isFolder === 'true') {
        return false;
    }

    const mediaType = card.getAttribute('data-mediatype') || '';
    if (mediaType === 'Video') {
        return true;
    }

    const itemType = card.getAttribute('data-type') || '';
    return VIDEO_TYPES.indexOf(itemType) !== -1;
}

function shouldSkipDirectPlayClick(target: HTMLElement): boolean {
    if (target.closest('.jf-yt-home-root, .jf-shorts-root')) {
        return true;
    }
    if (target.closest('button, input, .emby-checkbox, .cardOverlayButton-br, .itemSelectionPanel')) {
        return true;
    }
    if (target.closest('[data-action="menu"], [data-action="none"], [data-action="edit"]')) {
        return true;
    }
    const selectionPanel = document.querySelector('.selectionCommandsPanel:not(.hide)');
    return Boolean(selectionPanel);
}

function isShortsEnabled(): boolean {
    return hasYouTubeConfigLoaded() && currentConfig.shorts?.enabled !== false;
}

function isCardConfirmedShort(card: Element): boolean {
    if (!isShortsEnabled()) {
        return false;
    }
    if (card.getAttribute('data-yt-format') === 'short') {
        return true;
    }
    const normId = normalizeId(card.getAttribute('data-id'));
    return Boolean(normId && metadataCache.get(normId)?.isShort);
}

function isCardMetadataResolved(card: Element): boolean {
    if (card.hasAttribute('data-yt-format')) {
        return true;
    }
    const normId = normalizeId(card.getAttribute('data-id'));
    return Boolean(normId && (metadataCache.has(normId) || failedIds.has(normId)));
}

function collectCardIds(onlyConfirmedShorts: boolean, limit?: number): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const allCards = document.querySelectorAll('.card');

    for (const c of Array.from(allCards)) {
        if (
            c.closest('.jf-yt-home-root, .jf-shorts-root')
            || c.classList.contains('jf-yt-filtered-out')
            || !isVideoCardElement(c)
            || (onlyConfirmedShorts && !isCardConfirmedShort(c))
        ) {
            continue;
        }
        const rawId = (c.getAttribute('data-id') || '').trim();
        const norm = normalizeId(rawId);
        if (!rawId || !norm || seen.has(norm)) {
            continue;
        }
        seen.add(norm);
        ids.push(rawId);
        if (limit !== undefined && ids.length >= limit) {
            break;
        }
    }

    return ids;
}

function collectVisibleShortIds(): string[] {
    return collectCardIds(true);
}

function collectVisibleVideoIds(): string[] {
    return collectCardIds(false, BATCH_LIMIT);
}

function playShortQueue(id: string, serverId: string): void {
    const shortIds = collectVisibleShortIds();
    const normClicked = normalizeId(id);
    const clickedIndex = shortIds.findIndex(entry => normalizeId(entry) === normClicked);
    const queue = buildShortsQueueWindow(
        shortIds.length > 0 ? shortIds : [id],
        Math.max(0, clickedIndex)
    );
    void playbackManager.play({
        ids: queue.items,
        startIndex: queue.startIndex,
        serverId,
        fullscreen: true,
        startPositionTicks: 0
    });
}

function playSingleVideo(id: string, serverId: string, startPositionTicks: number): void {
    void playbackManager.play({
        ids: [id],
        serverId,
        fullscreen: true,
        startPositionTicks
    });
}

async function playCardAfterHydration(
    card: Element,
    id: string,
    normId: string,
    serverId: string,
    startPositionTicks: number,
    token: number
): Promise<void> {
    try {
        await ensureCardsHydrated(serverId, id, 450);
    } finally {
        if (pendingClickNormId === normId && token === pendingPlayToken) {
            pendingClickNormId = '';
        }
    }

    if (mountCount === 0 || token !== pendingPlayToken) {
        return;
    }

    if (isCardConfirmedShort(card)) {
        playShortQueue(id, serverId);
        return;
    }

    playSingleVideo(id, serverId, startPositionTicks);
}

function handleDocumentClick(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
    }

    const target = event.target as HTMLElement | null;
    if (!target || shouldSkipDirectPlayClick(target)) {
        return;
    }

    const card = target.closest('.card');
    if (!card || !isVideoCardElement(card)) {
        return;
    }

    const id = card.getAttribute('data-id');
    if (!id) {
        return;
    }

    const serverId = card.getAttribute('data-serverid')
        || ServerConnections.currentApiClient()?.serverId()
        || '';
    const startPositionTicks = parseInt(card.getAttribute('data-positionticks') || '0', 10) || 0;

    event.preventDefault();
    event.stopPropagation();

    if (isCardConfirmedShort(card)) {
        pendingPlayToken++;
        pendingClickNormId = '';
        playShortQueue(id, serverId);
        return;
    }

    if (!isCardMetadataResolved(card)) {
        const normId = normalizeId(id);
        if (normId && pendingClickNormId === normId) {
            return;
        }
        const token = ++pendingPlayToken;
        pendingClickNormId = normId;
        void playCardAfterHydration(card, id, normId, serverId, startPositionTicks, token);
        return;
    }

    pendingPlayToken++;
    pendingClickNormId = '';
    playSingleVideo(id, serverId, startPositionTicks);
}

function getExistingProgressPct(card: Element): number {
    const legacyFill = card.querySelector('.itemProgressBarForeground') as HTMLElement | null;
    if (legacyFill?.style.width) {
        const parsed = parseFloat(legacyFill.style.width);
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.min(100, Math.max(1.5, parsed));
        }
    }

    const muiProgress = card.querySelector('.itemLinearProgress[aria-valuenow]');
    if (muiProgress) {
        const raw = muiProgress.getAttribute('aria-valuenow');
        const parsed = raw ? parseFloat(raw) : 0;
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.min(100, Math.max(1.5, parsed));
        }
    }

    return 0;
}

function syncCardProgressBar(card: Element, pct: number): void {
    const scalable = card.querySelector('.cardScalable');
    if (!scalable) {
        return;
    }

    const existing = scalable.querySelector('.jf-yt-progress') as HTMLElement | null;

    if (pct <= 0) {
        card.removeAttribute('data-yt-progress');
        if (existing) {
            existing.remove();
        }
        return;
    }

    const clamped = Math.min(100, Math.max(1.5, pct));
    card.setAttribute('data-yt-progress', '1');

    if (existing) {
        const fill = existing.querySelector('.jf-yt-progress-fill') as HTMLElement | null;
        if (fill) {
            fill.style.width = `${clamped}%`;
        }
        return;
    }

    const bar = document.createElement('div');
    bar.className = 'jf-yt-progress';

    const fill = document.createElement('div');
    fill.className = 'jf-yt-progress-fill';
    fill.style.width = `${clamped}%`;

    bar.appendChild(fill);
    scalable.appendChild(bar);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createYouTubeBadgeSvg(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 17');
    svg.setAttribute('aria-hidden', 'true');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('width', '24');
    rect.setAttribute('height', '17');
    rect.setAttribute('rx', '4.2');
    rect.setAttribute('fill', '#ff0033');

    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M9.8 12.2V4.8L16 8.5l-6.2 3.7z');
    path.setAttribute('fill', '#ffffff');

    svg.appendChild(rect);
    svg.appendChild(path);
    return svg;
}

function createShortsBadgeSvg(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '12');
    svg.setAttribute('height', '12');
    svg.setAttribute('aria-hidden', 'true');

    const outer = document.createElementNS(SVG_NS, 'path');
    outer.setAttribute(
        'd',
        'M17.77 10.32l-1.2-.5L18 9.06a3.74 3.74 0 0 0-3.5-6.62L6.5 6.67A3.74 3.74 0 0 0 6.22 13.3l1.2.5-1.42.76a3.74 3.74 0 0 0 3.5 6.62l8-4.23a3.74 3.74 0 0 0 .27-6.63z'
    );
    outer.setAttribute('fill', '#ff0033');

    const tri = document.createElementNS(SVG_NS, 'path');
    tri.setAttribute('d', 'M10 15V9l5 3-5 3z');
    tri.setAttribute('fill', '#ffffff');

    svg.appendChild(outer);
    svg.appendChild(tri);
    return svg;
}

function createFacebookReelsBadgeSvg(size = 20): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '1');
    rect.setAttribute('y', '1');
    rect.setAttribute('width', '22');
    rect.setAttribute('height', '22');
    rect.setAttribute('rx', '6');
    rect.setAttribute('fill', '#1877f2');

    const lines = document.createElementNS(SVG_NS, 'path');
    lines.setAttribute('d', 'M1 8.2h22M8.2 1l2.5 7.2M14.3 1l2.5 7.2');
    lines.setAttribute('stroke', '#ffffff');
    lines.setAttribute('stroke-width', '1.5');
    lines.setAttribute('stroke-opacity', '0.92');
    lines.setAttribute('fill', 'none');

    const play = document.createElementNS(SVG_NS, 'path');
    play.setAttribute('d', 'M9.6 11.7v7.6l6.6-3.8-6.6-3.8z');
    play.setAttribute('fill', '#ffffff');

    svg.appendChild(rect);
    svg.appendChild(lines);
    svg.appendChild(play);
    return svg;
}

function sync4kBadge(container: HTMLElement, is4K: boolean): void {
    const existing = container.querySelector('.jf-yt-card-badge-4k') as HTMLElement | null;
    if (!is4K) {
        existing?.remove();
        return;
    }
    if (!existing) {
        const badge = document.createElement('span');
        badge.className = 'jf-yt-card-badge-4k';
        badge.textContent = '4K';
        container.appendChild(badge);
    }
}

function syncStatusBadge(
    container: HTMLElement,
    statusEntry: StatusFeedEntry | null,
    publishedLabel?: string,
    platformLabels?: Record<string, string>
): void {
    let badgeStatus = container.querySelector('.jf-yt-card-badge-status') as HTMLElement | null;
    if (!statusEntry) {
        badgeStatus?.remove();
        return;
    }
    const platform = resolveStatusPlatform(statusEntry);
    const tooltip = formatStatusTooltip(statusEntry, publishedLabel, platformLabels);
    const createSvg = () => (platform === 'facebook-reels' ? createFacebookReelsBadgeSvg() : createYouTubeBadgeSvg());

    if (!badgeStatus) {
        badgeStatus = document.createElement('span');
        badgeStatus.className = 'jf-yt-card-badge-status';
        badgeStatus.setAttribute('data-platform', platform);
        badgeStatus.appendChild(createSvg());
        container.insertBefore(badgeStatus, container.firstChild);
    } else if (badgeStatus.getAttribute('data-platform') !== platform) {
        badgeStatus.setAttribute('data-platform', platform);
        badgeStatus.textContent = '';
        badgeStatus.appendChild(createSvg());
    }
    badgeStatus.classList.toggle('jf-yt-card-badge-status--fb-reels', platform === 'facebook-reels');
    badgeStatus.title = tooltip;
    badgeStatus.setAttribute('aria-label', tooltip);
}

function syncShortBadge(
    scalable: Element,
    isShort: boolean,
    shortIcon?: ShortFormatIcon,
    shortLabel?: string
): void {
    const existing = scalable.querySelector('.jf-yt-card-badge-short') as HTMLElement | null;
    if (!isShort) {
        existing?.remove();
        return;
    }
    const iconKind: ShortFormatIcon = shortIcon === 'facebook-reels' ? 'facebook-reels' : 'youtube-shorts';
    const labelText = (shortLabel || 'Shorts').toUpperCase();
    const buildContent = (badge: HTMLElement) => {
        badge.setAttribute('data-short-icon', iconKind);
        badge.setAttribute('data-short-label', labelText);
        badge.classList.toggle('jf-yt-card-badge-short--fb-reels', iconKind === 'facebook-reels');
        const svg = iconKind === 'facebook-reels' ? createFacebookReelsBadgeSvg(12) : createShortsBadgeSvg();
        const text = document.createElement('span');
        text.textContent = labelText;
        badge.textContent = '';
        badge.appendChild(svg);
        badge.appendChild(text);
    };

    if (!existing) {
        const badge = document.createElement('span');
        badge.className = 'jf-yt-card-badge-short';
        buildContent(badge);
        scalable.appendChild(badge);
    } else if (
        existing.getAttribute('data-short-icon') !== iconKind
        || existing.getAttribute('data-short-label') !== labelText
    ) {
        buildContent(existing);
    }
}

interface SyncCardBadgesOptions {
    is4K: boolean;
    isShort: boolean;
    statusEntry: StatusFeedEntry | null;
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    shortIcon?: ShortFormatIcon;
    shortLabel?: string;
}

function syncCardBadges(card: Element, options: SyncCardBadgesOptions): void {
    const {
        is4K,
        isShort,
        statusEntry,
        publishedLabel,
        platformLabels,
        shortIcon,
        shortLabel
    } = options;
    const scalable = card.querySelector('.cardScalable');
    if (!scalable) {
        return;
    }

    syncShortBadge(scalable, isShort, shortIcon, shortLabel);

    let container = scalable.querySelector('.jf-yt-card-badges') as HTMLElement | null;

    if (!is4K && !statusEntry) {
        container?.remove();
        return;
    }

    if (!container) {
        container = document.createElement('div');
        container.className = 'jf-yt-card-badges';
        scalable.appendChild(container);
    }

    sync4kBadge(container, is4K);
    syncStatusBadge(container, statusEntry, publishedLabel, platformLabels);
}

function handleFloatingFilterChange(next: StatusFilterValue): void {
    activeFilter = next;
    writeListFilter(next);
    enhanceCards();
}

function handleFloatingFormatChange(next: VideoFormatFilterValue): void {
    activeFormatFilter = next;
    writeListFormatFilter(next);
    enhanceCards();
}

function unmountFloatingStatusBar(): void {
    document.body?.classList.remove('jf-yt-float-visible');
    if (floatingRoot) {
        floatingRoot.unmount();
        floatingRoot = null;
    }
    if (floatingContainer) {
        floatingContainer.remove();
        floatingContainer = null;
    }
}

function ensureFloatingContainer(): void {
    document.body?.classList.add('jf-yt-float-visible');

    if (!floatingContainer || !document.body.contains(floatingContainer)) {
        unmountFloatingStatusBar();
        document.body?.classList.add('jf-yt-float-visible');
        floatingContainer = document.createElement('div');
        floatingContainer.id = FLOATING_BAR_ID;
        document.body.appendChild(floatingContainer);
        floatingRoot = createRoot(floatingContainer);
    }
}

interface FloatingBarCounts {
    statusFeedEnabled: boolean;
    publishedCount: number;
    unpublishedCount: number;
    longCount: number;
    shortCount: number;
    totalCards: number;
}

function buildFloatingBarChildren(
    params: FloatingBarCounts,
    showFormatBar: boolean,
    showStatusBar: boolean
): React.ReactNode[] {
    const isVi = isVietnameseLocale();
    const allDefaultLabel = isVi ? 'Tất cả' : 'All';
    const children: React.ReactNode[] = [];

    if (showFormatBar) {
        children.push(
            React.createElement(FormatFilterBar, {
                key: 'format-filter',
                value: activeFormatFilter,
                onChange: handleFloatingFormatChange,
                counts: {
                    all: params.totalCards,
                    long: params.longCount,
                    short: params.shortCount
                },
                allLabel: allDefaultLabel,
                longLabel: isVi ? 'Video dài' : 'Videos',
                shortLabel: currentConfig.shorts?.label || 'Shorts',
                compact: true
            })
        );
    }

    if (showFormatBar && showStatusBar) {
        children.push(
            React.createElement('span', {
                key: 'divider',
                className: 'yt-floating-divider',
                'aria-hidden': true
            })
        );
    }

    if (showStatusBar) {
        children.push(
            React.createElement(StatusFilterBar, {
                key: 'status-filter',
                value: activeFilter,
                onChange: handleFloatingFilterChange,
                counts: {
                    all: params.totalCards,
                    published: params.publishedCount,
                    unpublished: params.unpublishedCount
                },
                allLabel: currentConfig.statusFeed?.allLabel || allDefaultLabel,
                unpublishedLabel: currentConfig.statusFeed?.unpublishedLabel || 'Unpublished',
                publishedLabel: currentConfig.statusFeed?.publishedLabel || 'Published',
                feedLabel: currentConfig.statusFeed?.label,
                compact: true
            })
        );
    }

    return children;
}

function syncFloatingFilterBar(params: FloatingBarCounts): void {
    const showStatusBar = params.statusFeedEnabled && (params.publishedCount + params.unpublishedCount > 0);
    const showFormatBar = isShortsEnabled() && params.shortCount > 0 && params.longCount > 0;

    if (!isLibraryListRoute() || (!showStatusBar && !showFormatBar)) {
        unmountFloatingStatusBar();
        return;
    }

    ensureFloatingContainer();
    if (!floatingRoot) {
        return;
    }

    const children = buildFloatingBarChildren(params, showFormatBar, showStatusBar);
    floatingRoot.render(
        React.createElement(
            'div',
            { className: 'yt-status-filter-bar yt-status-filter-bar--floating' },
            children
        )
    );
}

function markBatchFailed(batchIds: string[], exclude?: Set<string>): void {
    for (const rawId of batchIds) {
        const norm = normalizeId(rawId);
        if (norm && !exclude?.has(norm)) {
            failedIds.add(norm);
        }
    }
}

function clearBatchInFlight(batchIds: string[]): void {
    for (const rawId of batchIds) {
        const norm = normalizeId(rawId);
        if (norm) {
            inFlightIds.delete(norm);
            inFlightPromises.delete(norm);
        }
    }
}

function storeBatchItems(items: BaseItemDto[]): Set<string> {
    const returnedIds = new Set<string>();
    for (const item of items) {
        const norm = normalizeId(item.Id);
        if (!norm) {
            continue;
        }
        returnedIds.add(norm);
        metadataCache.set(norm, {
            is4K: isJellyfinItem4K(item),
            isShort: isJellyfinItemShort(item),
            path: item.Path || '',
            pct: getWatchProgress(item).pct
        });
    }
    return returnedIds;
}

async function hydrateBatch(serverId: string, batchIds: string[]): Promise<void> {
    const apiClient = serverId ?
        ServerConnections.getApiClient(serverId) :
        ServerConnections.currentApiClient();
    const resolvedServerId = serverId || apiClient?.serverId();
    const api = resolvedServerId ? ServerConnections.getApi(resolvedServerId) : undefined;
    const userId = apiClient?.getCurrentUserId();

    if (!api || !userId || batchIds.length === 0) {
        markBatchFailed(batchIds);
        clearBatchInFlight(batchIds);
        return;
    }

    try {
        const response = await getLibraryApi(api).getItems({
            userId,
            ids: batchIds,
            fields: [
                ItemFields.Path,
                ItemFields.Width,
                ItemFields.Height,
                ItemFields.PrimaryImageAspectRatio,
                ItemFields.DateCreated
            ],
            enableUserData: true
        });

        const returnedIds = storeBatchItems(response.data.Items || []);
        markBatchFailed(batchIds, returnedIds);
    } catch {
        markBatchFailed(batchIds);
    } finally {
        clearBatchInFlight(batchIds);
        scheduleScan();
    }
}

function hydrateMissingMetadata(pendingByServer: Map<string, string[]>): void {
    pendingByServer.forEach((rawIds, serverId) => {
        for (let i = 0; i < rawIds.length; i += BATCH_LIMIT) {
            const batch = rawIds.slice(i, i + BATCH_LIMIT);
            for (const id of batch) {
                const norm = normalizeId(id);
                if (norm) {
                    inFlightIds.add(norm);
                }
            }
            const promise = hydrateBatch(serverId, batch);
            for (const id of batch) {
                const norm = normalizeId(id);
                if (norm && inFlightIds.has(norm)) {
                    inFlightPromises.set(norm, promise);
                }
            }
            void promise;
        }
    });
}

async function waitForInFlightPromises(targetNorms: string[], timeoutMs: number): Promise<void> {
    const waitPromises = new Set<Promise<void>>();
    for (const norm of targetNorms) {
        const promise = inFlightPromises.get(norm);
        if (promise) {
            waitPromises.add(promise);
        }
    }

    if (waitPromises.size === 0) {
        return;
    }

    const settledAll = Promise.all(
        Array.from(waitPromises).map(promise => promise.catch(() => undefined))
    ).then(() => undefined);

    let timerId: number | null = null;
    const timeoutPromise = new Promise<void>((resolve) => {
        timerId = window.setTimeout(resolve, timeoutMs);
    });

    await Promise.race([settledAll, timeoutPromise]);
    if (timerId !== null) {
        window.clearTimeout(timerId);
    }
}

async function ensureCardsHydrated(serverId: string, cardId: string, timeoutMs = 450): Promise<void> {
    const candidateIds = collectVisibleVideoIds();
    const normClicked = normalizeId(cardId);
    if (normClicked && !candidateIds.some(entry => normalizeId(entry) === normClicked)) {
        candidateIds.unshift(cardId);
    }

    const missingIds: string[] = [];
    const targetNorms: string[] = [];
    const seenNorms = new Set<string>();

    for (const rawId of candidateIds) {
        const norm = normalizeId(rawId);
        if (!norm || seenNorms.has(norm)) {
            continue;
        }
        seenNorms.add(norm);
        if (metadataCache.has(norm) || failedIds.has(norm)) {
            continue;
        }
        targetNorms.push(norm);
        if (!inFlightIds.has(norm)) {
            missingIds.push(rawId);
        }
    }

    if (missingIds.length > 0) {
        const pendingByServer = new Map<string, string[]>();
        pendingByServer.set(serverId, missingIds);
        hydrateMissingMetadata(pendingByServer);
    }

    await waitForInFlightPromises(targetNorms, timeoutMs);
}

function resolveCardStatus(
    rawPath: string,
    statusFeedEnabled: boolean
): { statusEntry: StatusFeedEntry | null; cardState: 'published' | 'unpublished' | null } {
    if (!statusFeedEnabled || !rawPath) {
        return { statusEntry: null, cardState: null };
    }

    const key = matchStatusKey(rawPath, currentConfig.statusFeed?.keyRules);
    if (!key) {
        return { statusEntry: null, cardState: null };
    }

    const statusEntry = getItemStatusInfo(rawPath, currentConfig, currentFeed);
    return {
        statusEntry,
        cardState: statusEntry ? 'published' : 'unpublished'
    };
}

function queueCardHydration(
    rawId: string,
    normId: string,
    serverId: string,
    cached: CachedItemMeta | undefined,
    pendingByServer: Map<string, string[]>,
    queuedInScan: Set<string>
): void {
    if (cached || !normId || failedIds.has(normId) || inFlightIds.has(normId) || queuedInScan.has(normId)) {
        return;
    }

    queuedInScan.add(normId);
    const list = pendingByServer.get(serverId) || [];
    list.push(rawId);
    pendingByServer.set(serverId, list);
}

interface CardScanMeta {
    card: Element;
    cardState: 'published' | 'unpublished' | null;
    format: 'long' | 'short' | null;
}

function enhanceSingleCard(
    card: Element,
    statusFeedEnabled: boolean,
    pendingByServer: Map<string, string[]>,
    queuedInScan: Set<string>
): CardScanMeta {
    const rawId = (card.getAttribute('data-id') || '').trim();
    const normId = normalizeId(rawId);
    const serverId = (card.getAttribute('data-serverid') || '').trim();
    const cached = normId ? metadataCache.get(normId) : undefined;

    queueCardHydration(rawId, normId, serverId, cached, pendingByServer, queuedInScan);

    const is4K = Boolean(cached?.is4K);
    if (is4K) {
        card.setAttribute('data-is-4k', 'true');
    } else {
        card.removeAttribute('data-is-4k');
    }

    const shortsOn = isShortsEnabled();
    let format: 'long' | 'short' | null = null;
    if (cached && shortsOn) {
        format = cached.isShort ? 'short' : 'long';
        card.setAttribute('data-yt-format', format);
    } else {
        card.removeAttribute('data-yt-format');
    }

    const progressPct = cached && cached.pct > 0 ? cached.pct : getExistingProgressPct(card);
    syncCardProgressBar(card, progressPct);

    const rawPath = cached?.path || card.getAttribute('data-path') || '';
    const { statusEntry, cardState } = resolveCardStatus(rawPath, statusFeedEnabled);

    if (cardState) {
        card.setAttribute('data-yt-state', cardState);
    } else {
        card.removeAttribute('data-yt-state');
    }

    syncCardBadges(card, {
        is4K,
        isShort: format === 'short',
        statusEntry,
        publishedLabel: currentConfig.statusFeed?.publishedLabel,
        platformLabels: currentConfig.statusFeed?.platformLabels,
        shortIcon: currentConfig.shorts?.icon,
        shortLabel: currentConfig.shorts?.label
    });
    return { card, cardState, format };
}

function applyCardFilters(
    scannedCards: CardScanMeta[],
    statusFeedEnabled: boolean,
    isListPage: boolean,
    applyFormatFilter: boolean
): void {
    const checkStatus = statusFeedEnabled && isListPage && activeFilter !== 'all';

    for (const meta of scannedCards) {
        const filteredByStatus = Boolean(checkStatus && meta.cardState && meta.cardState !== activeFilter);
        const filteredByFormat = Boolean(applyFormatFilter && meta.format && meta.format !== activeFormatFilter);
        meta.card.classList.toggle('jf-yt-filtered-out', filteredByStatus || filteredByFormat);
    }
}

function enhanceCards(): void {
    const statusFeedUrl = (currentConfig.statusFeed?.url || '').trim();
    const statusFeedEnabled = Boolean(statusFeedUrl) && currentFeed.loaded;
    const isListPage = isLibraryListRoute();

    const pendingByServer = new Map<string, string[]>();
    const queuedInScan = new Set<string>();
    const scannedCards: CardScanMeta[] = [];

    let publishedCount = 0;
    let unpublishedCount = 0;
    let longCount = 0;
    let shortCount = 0;

    for (const card of Array.from(document.querySelectorAll('.card'))) {
        if (card.closest('.jf-yt-home-root, .jf-shorts-root')) {
            continue;
        }
        if (!isVideoCardElement(card)) {
            card.classList.remove('jf-yt-filtered-out');
            continue;
        }

        const meta = enhanceSingleCard(card, statusFeedEnabled, pendingByServer, queuedInScan);
        scannedCards.push(meta);

        if (meta.cardState === 'published') {
            publishedCount++;
        } else if (meta.cardState === 'unpublished') {
            unpublishedCount++;
        }

        if (meta.format === 'short') {
            shortCount++;
        } else if (meta.format === 'long') {
            longCount++;
        }
    }

    const shortsOn = isShortsEnabled();
    const applyFormatFilter = isListPage && shortsOn && shortCount > 0 && longCount > 0 && activeFormatFilter !== 'all';
    applyCardFilters(scannedCards, statusFeedEnabled, isListPage, applyFormatFilter);

    if (pendingByServer.size > 0) {
        hydrateMissingMetadata(pendingByServer);
    }

    syncFloatingFilterBar({
        statusFeedEnabled,
        publishedCount,
        unpublishedCount,
        longCount,
        shortCount,
        totalCards: scannedCards.length
    });
}

function scheduleScan(): void {
    if (scanTimer !== null) {
        return;
    }

    scanTimer = window.setTimeout(() => {
        scanTimer = null;
        enhanceCards();
    }, SCAN_DEBOUNCE_MS);
}

function syncStatusFeedPolling(config: YouTubeWebConfig): void {
    const feedUrl = (config.statusFeed?.url || '').trim();
    if (!feedUrl) {
        polledFeedUrl = '';
        if (pollTimer !== null) {
            window.clearInterval(pollTimer);
            pollTimer = null;
        }
        return;
    }

    void loadStatusFeed(config);

    if (polledFeedUrl === feedUrl && pollTimer !== null) {
        return;
    }

    if (pollTimer !== null) {
        window.clearInterval(pollTimer);
    }

    polledFeedUrl = feedUrl;
    const rawPoll = config.statusFeed?.pollIntervalMs;
    const intervalMs = typeof rawPoll === 'number' && Number.isFinite(rawPoll) && rawPoll > 0 ?
        Math.max(rawPoll, 15000) :
        60000;

    pollTimer = window.setInterval(() => {
        void loadStatusFeed(currentConfig, true);
    }, intervalMs);
}

function handleMutationRecords(records: MutationRecord[]): void {
    for (const record of records) {
        const target = record.target as Node | null;
        if (target && floatingContainer && floatingContainer.contains(target)) {
            continue;
        }
        scheduleScan();
        return;
    }
}

function handleRouteChange(): void {
    scheduleScan();
}

function teardown(): void {
    pendingPlayToken++;
    pendingClickNormId = '';

    if (scanTimer !== null) {
        window.clearTimeout(scanTimer);
        scanTimer = null;
    }

    if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
    }
    polledFeedUrl = '';

    if (mutationObserver) {
        mutationObserver.disconnect();
        mutationObserver = null;
    }

    if (unsubConfig) {
        unsubConfig();
        unsubConfig = null;
    }

    if (unsubFeed) {
        unsubFeed();
        unsubFeed = null;
    }

    document.removeEventListener('click', handleDocumentClick, true);
    window.removeEventListener('hashchange', handleRouteChange);
    window.removeEventListener('popstate', handleRouteChange);
    document.removeEventListener('viewshow', handleRouteChange);
    document.removeEventListener('pageshow', handleRouteChange);

    unmountFloatingStatusBar();
}

/**
 * Triggers an immediate debounced rescan of legacy/modern cards outside YouTubeHome.
 */
export function triggerLegacyCardRefresh(): void {
    scheduleScan();
}

/**
 * Mounts delegated direct-play click handling, 4K/Shorts/status metadata hydration, red progress bars,
 * and floating StatusFilterBar + FormatFilterBar support for legacy and upstream library card views.
 */
export function mountLegacyCardEnhancer(): () => void {
    mountCount++;

    if (mountCount === 1) {
        currentConfig = getCachedYouTubeConfig();
        currentFeed = getCachedStatusFeed();

        unsubConfig = subscribeYouTubeConfig(cfg => {
            currentConfig = cfg;
            syncStatusFeedPolling(cfg);
            scheduleScan();
        });

        unsubFeed = subscribeStatusFeed(feed => {
            currentFeed = feed;
            scheduleScan();
        });

        void loadYouTubeConfig().then(() => {
            currentConfig = getCachedYouTubeConfig();
            syncStatusFeedPolling(currentConfig);
            scheduleScan();
        });
        syncStatusFeedPolling(currentConfig);

        document.addEventListener('click', handleDocumentClick, true);
        window.addEventListener('hashchange', handleRouteChange);
        window.addEventListener('popstate', handleRouteChange);
        document.addEventListener('viewshow', handleRouteChange);
        document.addEventListener('pageshow', handleRouteChange);

        if (document.body) {
            mutationObserver = new MutationObserver(handleMutationRecords);
            mutationObserver.observe(document.body, {
                childList: true,
                subtree: true
            });
        }

        scheduleScan();
    } else {
        scheduleScan();
    }

    let cleaned = false;
    return () => {
        if (cleaned) {
            return;
        }
        cleaned = true;
        mountCount = Math.max(0, mountCount - 1);
        if (mountCount === 0) {
            teardown();
        }
    };
}
