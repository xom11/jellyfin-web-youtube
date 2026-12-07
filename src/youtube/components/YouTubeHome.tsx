import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { MediaType } from '@jellyfin/sdk/lib/generated-client/models/media-type';
import { SortOrder } from '@jellyfin/sdk/lib/generated-client/models/sort-order';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import { useQueries, useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import React, { type FC, useCallback, useEffect, useMemo, useState } from 'react';

import itemContextMenu from 'components/itemContextMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import { EventType } from 'constants/eventType';
import { useUserViews } from 'hooks/api/useUserViews';
import { useApi } from 'hooks/useApi';
import globalize from 'lib/globalize';
import Events from 'utils/events';
import { queryClient } from 'utils/query/queryClient';

import { type ShortFormatIcon, type YouTubeWebConfig } from '../config';
import { useStatusFeed } from '../hooks/useStatusFeed';
import { useYouTubeConfigStatus } from '../hooks/useYouTubeConfig';
import {
    type StatusFeedEntry,
    formatStatusTooltip,
    getItemStatusInfo,
    resolveStatusPlatform
} from '../statusFeed';
import {
    type ResolvedLibraryAppearance,
    isLibraryHidden,
    matchStatusKey,
    resolveLibraryAppearance
} from '../utils/configMatcher';
import { formatDurationTicks, formatRelativeDate, getWatchProgress } from '../utils/formatting';
import { isJellyfinItem4K, normalizeId } from '../utils/platform';
import {
    buildShortsQueueWindow,
    classifyVideosByFormat,
    isExplicitShortSourceItem,
    isJellyfinItemShort,
    mergeAndSortShorts,
    type VideoFormatFilterValue
} from '../utils/shorts';
import { buildLeafTopicEntries, type LeafTopicEntry } from '../utils/topicFolders';
import {
    FEED_ITEM_FIELDS,
    getCardThumbnailUrl,
    getStatusForPath,
    isVietnameseLocale,
    type VideoStatusState
} from '../utils/videoFeed';

import { FormatFilterBar } from './FormatFilterBar';
import { renderLibraryGlyph } from './LibraryBrandIcon';
import {
    FacebookReelsLogoSvg,
    PublishedPlatformBadgeSvg,
    ShortFormatLogoSvg,
    YouTubeLogoSvg
} from './ShortsGlyph';
import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';
import './YouTubeHome.scss';

const SESSION_STATUS_KEY = 'jfYtHomeStatusFilter';
const SESSION_FORMAT_KEY = 'jfYtHomeFormatFilter';
const FLAT_GRID_LIMIT = 8;
const STRIP_DISPLAY_LIMIT = 12;
const SHORTS_SHELF_LIMIT = 14;
const SKELETON_IDS = ['sk-1', 'sk-2', 'sk-3', 'sk-4', 'sk-5', 'sk-6'];

interface VisibleLibraryEntry {
    lib: BaseItemDto;
    appearance: ResolvedLibraryAppearance;
    isPlaylists: boolean;
}

interface LibrarySectionData {
    mode: 'playlists' | 'folders' | 'grid' | 'strip';
    playlists: BaseItemDto[];
    topics: LeafTopicEntry[];
    rootVideos: BaseItemDto[];
    allVideos: BaseItemDto[];
    totalCount: number;
}

interface EnrichedVideoEntry {
    item: BaseItemDto;
    lib: BaseItemDto;
    appearance: ResolvedLibraryAppearance;
    statusInfo: StatusFeedEntry | null;
    statusState: VideoStatusState;
    isShort: boolean;
}

interface SectionRenderItem {
    entry: VisibleLibraryEntry;
    data?: LibrarySectionData;
}

function readInitialStatusFilter(): StatusFilterValue {
    try {
        const raw = window.sessionStorage.getItem(SESSION_STATUS_KEY) || 'all';
        if (raw === 'published' || raw === 'unpublished' || raw === 'all') {
            return raw;
        }
        return 'all';
    } catch {
        return 'all';
    }
}

function writeStatusFilter(value: StatusFilterValue): void {
    try {
        window.sessionStorage.setItem(SESSION_STATUS_KEY, value);
    } catch {
        // Ignore restricted storage
    }
}

function readInitialFormatFilter(): VideoFormatFilterValue {
    try {
        const raw = window.sessionStorage.getItem(SESSION_FORMAT_KEY) || 'all';
        if (raw === 'long' || raw === 'short' || raw === 'all') {
            return raw;
        }
        return 'all';
    } catch {
        return 'all';
    }
}

function writeFormatFilter(value: VideoFormatFilterValue): void {
    try {
        window.sessionStorage.setItem(SESSION_FORMAT_KEY, value);
    } catch {
        // Ignore restricted storage
    }
}

function getCategoryStyle(appearance: ResolvedLibraryAppearance): React.CSSProperties {
    return {
        ['--jf-hl-color' as string]: appearance.color,
        ['--jf-hl-rgb' as string]: appearance.rgb,
        ['--jf-hl-strong' as string]: appearance.strongColor
    };
}

function computeTopicStatusStats(
    topic: LeafTopicEntry,
    isStatusFeedActive: boolean,
    config: YouTubeWebConfig,
    statusFeed: ReturnType<typeof useStatusFeed>
): { total: number; pub: number; ytPub: number; fbReelsPub: number; unpub: number } {
    const total = topic.videoPaths.length || topic.count || 0;
    if (!isStatusFeedActive) {
        return { total, pub: 0, ytPub: 0, fbReelsPub: 0, unpub: 0 };
    }
    let tracked = 0;
    let ytPub = 0;
    let fbReelsPub = 0;
    for (const path of topic.videoPaths) {
        const key = matchStatusKey(path, config.statusFeed?.keyRules);
        if (!key) {
            continue;
        }
        tracked++;
        const info = getItemStatusInfo(path, config, statusFeed);
        if (info) {
            if (resolveStatusPlatform(info) === 'facebook-reels') {
                fbReelsPub++;
            } else {
                ytPub++;
            }
        }
    }
    const pub = ytPub + fbReelsPub;
    return {
        total,
        pub,
        ytPub,
        fbReelsPub,
        unpub: Math.max(0, tracked - pub)
    };
}

function addItemsToMap(map: Map<string, BaseItemDto>, items: BaseItemDto[]): void {
    for (const item of items) {
        if (item.Id) {
            map.set(item.Id, item);
        }
    }
}

function collectKnownItems(
    resumeEntries: EnrichedVideoEntry[],
    sections: SectionRenderItem[],
    extraShortEntries: EnrichedVideoEntry[]
): Map<string, BaseItemDto> {
    const map = new Map<string, BaseItemDto>();
    for (const entry of resumeEntries) {
        if (entry.item.Id) {
            map.set(entry.item.Id, entry.item);
        }
    }
    for (const entry of extraShortEntries) {
        if (entry.item.Id) {
            map.set(entry.item.Id, entry.item);
        }
    }
    for (const sec of sections) {
        if (!sec.data) {
            continue;
        }
        addItemsToMap(map, sec.data.playlists);
        addItemsToMap(map, sec.data.allVideos);
        addItemsToMap(map, sec.data.rootVideos);
    }
    return map;
}

function collectExtraShortsLibraries(
    userItems: BaseItemDto[],
    visibleLibraries: VisibleLibraryEntry[],
    config: YouTubeWebConfig
): VisibleLibraryEntry[] {
    if (config.shorts?.enabled === false) {
        return [];
    }
    const visibleSet = new Set(visibleLibraries.map(e => normalizeId(e.lib.Id)));
    const sourceIds = config.shorts?.sourceLibraryIds || [];
    const result: VisibleLibraryEntry[] = [];

    userItems.forEach((lib, idx) => {
        if (!lib.Id || lib.CollectionType === CollectionType.Playlists) {
            return;
        }
        const norm = normalizeId(lib.Id);
        if (visibleSet.has(norm) || sourceIds.indexOf(norm) === -1) {
            return;
        }
        result.push({
            lib,
            appearance: resolveLibraryAppearance(lib, config, idx),
            isPlaylists: false
        });
    });

    return result;
}

function addSectionShortsToCollector(
    sec: SectionRenderItem,
    entryByNormId: Map<string, EnrichedVideoEntry>,
    lists: BaseItemDto[][],
    buildEntry: (item: BaseItemDto, libEntry: VisibleLibraryEntry, forceShort?: boolean) => EnrichedVideoEntry
): void {
    if (sec.entry.isPlaylists || !sec.data) {
        return;
    }
    const shortsInLib = sec.data.allVideos.filter(v => isJellyfinItemShort(v));
    if (shortsInLib.length === 0) {
        return;
    }
    for (const v of shortsInLib) {
        const norm = normalizeId(v.Id);
        if (norm) {
            entryByNormId.set(norm, buildEntry(v, sec.entry, true));
        }
    }
    lists.push(shortsInLib);
}

function computeAggregatedShorts(
    librarySections: SectionRenderItem[],
    extraShortEntries: EnrichedVideoEntry[],
    buildEntry: (item: BaseItemDto, libEntry: VisibleLibraryEntry, forceShort?: boolean) => EnrichedVideoEntry,
    enabled: boolean
): EnrichedVideoEntry[] {
    if (!enabled) {
        return [];
    }
    const entryByNormId = new Map<string, EnrichedVideoEntry>();
    const lists: BaseItemDto[][] = [];

    for (const sec of librarySections) {
        addSectionShortsToCollector(sec, entryByNormId, lists, buildEntry);
    }

    if (extraShortEntries.length > 0) {
        const extraItems: BaseItemDto[] = [];
        for (const e of extraShortEntries) {
            const norm = normalizeId(e.item.Id);
            if (norm) {
                entryByNormId.set(norm, e);
            }
            extraItems.push(e.item);
        }
        lists.push(extraItems);
    }

    return mergeAndSortShorts(lists)
        .map(item => entryByNormId.get(normalizeId(item.Id)))
        .filter((entry): entry is EnrichedVideoEntry => Boolean(entry));
}

function claimUniqueId(seenIds: Set<string>, id: string | null | undefined): boolean {
    const norm = normalizeId(id);
    if (!norm) {
        return true;
    }
    if (seenIds.has(norm)) {
        return false;
    }
    seenIds.add(norm);
    return true;
}

function collectUniqueSectionVideos(librarySections: SectionRenderItem[]): { videos: BaseItemDto[]; seenIds: Set<string> } {
    const seenIds = new Set<string>();
    const videos: BaseItemDto[] = [];

    for (const sec of librarySections) {
        if (sec.entry.isPlaylists || !sec.data) {
            continue;
        }
        for (const video of sec.data.allVideos) {
            if (claimUniqueId(seenIds, video.Id)) {
                videos.push(video);
            }
        }
    }

    return { videos, seenIds };
}

export function computeFormatCounts(
    librarySections: SectionRenderItem[],
    extraShortEntries: EnrichedVideoEntry[],
    shortsEnabled = true
): { all: number; long: number; short: number } {
    const { videos, seenIds } = collectUniqueSectionVideos(librarySections);
    let longCount = 0;
    let shortCount = 0;

    for (const video of videos) {
        if (shortsEnabled && isJellyfinItemShort(video)) {
            shortCount++;
        } else {
            longCount++;
        }
    }

    if (shortsEnabled) {
        for (const extra of extraShortEntries) {
            if (claimUniqueId(seenIds, extra.item.Id)) {
                shortCount++;
            }
        }
    }

    return {
        all: longCount + shortCount,
        long: longCount,
        short: shortCount
    };
}

function resolveHomeCardPlayPayload(
    item: BaseItemDto,
    queueScope: string | undefined,
    queueIndex: number,
    filteredAggregatedShorts: EnrichedVideoEntry[],
    libraryShortsQueues: Map<string, BaseItemDto[]>,
    shortsEnabled = true
): { items: BaseItemDto[]; startIndex?: number; startPositionTicks: number } {
    if (shortsEnabled && queueScope === 'home-shorts' && queueIndex >= 0) {
        const queue = buildShortsQueueWindow(filteredAggregatedShorts.map(e => e.item), queueIndex);
        if (queue.items.length > 0) {
            return { items: queue.items, startIndex: queue.startIndex, startPositionTicks: 0 };
        }
    }

    const libShorts = shortsEnabled && queueScope && queueIndex >= 0 ? libraryShortsQueues.get(queueScope) : undefined;
    if (libShorts && queueIndex < libShorts.length) {
        const queue = buildShortsQueueWindow(libShorts, queueIndex);
        return { items: queue.items, startIndex: queue.startIndex, startPositionTicks: 0 };
    }

    const progress = getWatchProgress(item);
    if (shortsEnabled && isJellyfinItemShort(item) && filteredAggregatedShorts.length > 0) {
        const itemNorm = normalizeId(item.Id);
        const tail = filteredAggregatedShorts.map(e => e.item).filter(s => normalizeId(s.Id) !== itemNorm);
        const queue = buildShortsQueueWindow([item, ...tail], 0);
        return { items: queue.items, startIndex: 0, startPositionTicks: progress.positionTicks };
    }

    return { items: [item], startPositionTicks: progress.positionTicks };
}

function computeStatusCounts(
    librarySections: SectionRenderItem[],
    extraShortEntries: EnrichedVideoEntry[],
    formatFilter: VideoFormatFilterValue,
    isStatusFeedActive: boolean,
    config: YouTubeWebConfig,
    statusFeed: ReturnType<typeof useStatusFeed>
): { all: number; published: number; unpublished: number } {
    const seenIds = new Set<string>();
    let all = 0;
    let published = 0;
    let unpublished = 0;

    const record = (video: BaseItemDto, isShort: boolean) => {
        if (formatFilter === 'short' && !isShort) {
            return;
        }
        if (formatFilter === 'long' && isShort) {
            return;
        }
        const norm = normalizeId(video.Id);
        if (norm) {
            if (seenIds.has(norm)) {
                return;
            }
            seenIds.add(norm);
        }
        const st = getStatusForPath(video.Path, isStatusFeedActive, config, statusFeed);
        all++;
        if (st.statusState === 'published') {
            published++;
        } else if (st.statusState === 'unpublished') {
            unpublished++;
        }
    };

    for (const sec of librarySections) {
        if (sec.entry.isPlaylists || !sec.data) {
            continue;
        }
        for (const video of sec.data.allVideos) {
            record(video, isJellyfinItemShort(video));
        }
    }

    for (const extra of extraShortEntries) {
        record(extra.item, true);
    }

    return { all, published, unpublished };
}

function buildFlatCountText(
    longCount: number,
    shortCount: number,
    totalCount: number,
    hasActiveFilter: boolean,
    shortLabel = 'Shorts'
): string {
    if (longCount > 0 && shortCount > 0) {
        return `${longCount} video \u00b7 ${shortCount} ${shortLabel}`;
    }
    if (shortCount > 0) {
        return `${shortCount} ${shortLabel}`;
    }
    return hasActiveFilter ? `${longCount} video` : `${totalCount} video`;
}

interface HomeVideoCardProps {
    entry: EnrichedVideoEntry;
    api: ReturnType<typeof useApi>['api'];
    defaultServerId: string;
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    shortIcon?: ShortFormatIcon;
    shortBadgeLabel?: string;
    onPlay: (event: React.MouseEvent<HTMLAnchorElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
    compact?: boolean;
    variant?: 'video' | 'short';
    queueScope?: string;
    queueIndex?: number;
}

const HomeVideoCard: FC<HomeVideoCardProps> = ({
    entry,
    api,
    defaultServerId,
    publishedLabel,
    platformLabels,
    shortIcon,
    shortBadgeLabel = 'SHORTS',
    onPlay,
    onContextMenu,
    compact = false,
    variant = 'video',
    queueScope,
    queueIndex
}) => {
    const { item, appearance, statusInfo, isShort } = entry;
    const itemId = item.Id || '';
    const serverId = item.ServerId || defaultServerId;
    const detailsUrl = appRouter.getRouteUrl(item, { serverId });
    const thumbUrl = getCardThumbnailUrl(api, item, variant === 'short' ? 480 : 640);
    const durationLabel = formatDurationTicks(item.RunTimeTicks);
    const progress = getWatchProgress(item);
    const is4K = isJellyfinItem4K(item);
    const relativeDate = formatRelativeDate(item.DateCreated || item.PremiereDate);
    const subtitle = relativeDate ? `${appearance.label} \u00b7 ${relativeDate}` : appearance.label;
    const statusTooltip = statusInfo ? formatStatusTooltip(statusInfo, publishedLabel, platformLabels) : '';
    const statusPlatform = statusInfo ? resolveStatusPlatform(statusInfo) : 'youtube';
    const isShortCard = variant === 'short';
    const isPortraitInWide = !isShortCard && isShort;
    const isFbReelsShort = shortIcon === 'facebook-reels';

    return (
        <article
            className={classNames(
                'jf-hl-video-card',
                {
                    'jf-hl-video-card--strip': compact && !isShortCard,
                    'jf-hl-short-card': isShortCard,
                    'jf-hl-short-card--strip': compact && isShortCard
                }
            )}
        >
            <a
                href={detailsUrl}
                data-item-id={itemId}
                data-queue-scope={queueScope}
                data-queue-index={typeof queueIndex === 'number' ? String(queueIndex) : undefined}
                onClick={onPlay}
                className={classNames(
                    'jf-hl-thumb-link',
                    {
                        'jf-hl-thumb-link--short': isShortCard,
                        'jf-hl-thumb-link--portrait-in-wide': isPortraitInWide
                    }
                )}
                aria-label={item.Name || 'Play video'}
            >
                {thumbUrl ? (
                    <img
                        src={thumbUrl}
                        alt={item.Name || ''}
                        loading='lazy'
                        decoding='async'
                        className='jf-hl-thumb-img'
                    />
                ) : (
                    <div className='jf-hl-thumb-placeholder' style={getCategoryStyle(appearance)}>
                        {isShortCard ? (
                            <ShortFormatLogoSvg size={28} icon={shortIcon} />
                        ) : (
                            renderLibraryGlyph(appearance.icon, entry.lib.CollectionType, 28)
                        )}
                    </div>
                )}

                {(statusInfo || is4K) && (
                    <div className='jf-hl-top-badges'>
                        {statusInfo && (
                            <span
                                className={classNames(
                                    'jf-hl-yt-tag',
                                    { 'jf-hl-yt-tag--fb-reels': statusPlatform === 'facebook-reels' }
                                )}
                                title={statusTooltip}
                                aria-label={statusTooltip}
                            >
                                <PublishedPlatformBadgeSvg platform={statusPlatform} />
                            </span>
                        )}
                        {is4K && <span className='jf-hl-4k-tag'>4K</span>}
                    </div>
                )}

                {isShortCard && (
                    <span className='jf-hl-short-pill' aria-hidden='true'>
                        <ShortFormatLogoSvg size={13} icon={shortIcon} />
                    </span>
                )}

                {isPortraitInWide && (
                    <span
                        className={classNames(
                            'jf-hl-short-badge',
                            { 'jf-hl-short-badge--fb-reels': isFbReelsShort }
                        )}
                    >
                        <ShortFormatLogoSvg size={12} icon={shortIcon} />
                        <span>{shortBadgeLabel}</span>
                    </span>
                )}

                {durationLabel && <span className='jf-hl-duration'>{durationLabel}</span>}

                {progress.pct > 0 && (
                    <div className='jf-hl-progress'>
                        <div className='jf-hl-progress-fill' style={{ width: `${progress.pct}%` }} />
                    </div>
                )}
            </a>

            <div className='jf-hl-video-meta'>
                <div className='jf-hl-video-text'>
                    <a
                        href={detailsUrl}
                        data-item-id={itemId}
                        data-queue-scope={queueScope}
                        data-queue-index={typeof queueIndex === 'number' ? String(queueIndex) : undefined}
                        onClick={onPlay}
                        className='jf-hl-video-title'
                        title={item.Name || undefined}
                    >
                        {item.Name || 'Untitled'}
                    </a>
                    <div className='jf-hl-video-sub'>{subtitle}</div>
                </div>

                <button
                    type='button'
                    data-item-id={itemId}
                    onClick={onContextMenu}
                    className='jf-hl-menu-btn'
                    aria-label='More options'
                    title='More options'
                >
                    <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                        <path d='M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z' />
                    </svg>
                </button>
            </div>
        </article>
    );
};

async function fetchSingleLibrarySection(
    api: NonNullable<ReturnType<typeof useApi>['api']>,
    userId: string,
    entry: VisibleLibraryEntry,
    signal: AbortSignal
): Promise<LibrarySectionData> {
    const libId = entry.lib.Id || '';
    const libraryApi = getLibraryApi(api);

    if (entry.isPlaylists) {
        const res = await libraryApi.getItems({
            userId,
            parentId: libId,
            recursive: false,
            sortBy: [ItemSortBy.DateCreated, ItemSortBy.SortName],
            sortOrder: [SortOrder.Descending],
            fields: [
                ItemFields.ChildCount,
                ItemFields.RecursiveItemCount,
                ItemFields.DateCreated,
                ItemFields.PrimaryImageAspectRatio
            ],
            enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
            imageTypeLimit: 1,
            enableUserData: true,
            limit: 60
        }, { signal });
        const playlists = (res.data.Items || []).filter(it => Boolean(it.Id));
        return {
            mode: 'playlists',
            playlists,
            topics: [],
            rootVideos: [],
            allVideos: [],
            totalCount: res.data.TotalRecordCount ?? playlists.length
        };
    }

    const directRes = await libraryApi.getItems({
        userId,
        parentId: libId,
        recursive: false,
        sortBy: [ItemSortBy.DateCreated, ItemSortBy.SortName],
        sortOrder: [SortOrder.Descending],
        fields: [
            ItemFields.ChildCount,
            ItemFields.RecursiveItemCount,
            ...FEED_ITEM_FIELDS
        ],
        enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
        imageTypeLimit: 1,
        enableUserData: true,
        limit: 250
    }, { signal });

    const directItems = directRes.data.Items || [];
    const hasFolders = directItems.some(it => Boolean(it.IsFolder));

    if (hasFolders) {
        const [foldersRes, videosRes] = await Promise.all([
            libraryApi.getItems({
                userId,
                parentId: libId,
                recursive: true,
                includeItemTypes: [BaseItemKind.Folder],
                fields: [
                    ItemFields.ChildCount,
                    ItemFields.RecursiveItemCount,
                    ItemFields.Path
                ],
                limit: 300
            }, { signal }),
            libraryApi.getItems({
                userId,
                parentId: libId,
                recursive: true,
                includeItemTypes: [
                    BaseItemKind.Video,
                    BaseItemKind.Movie,
                    BaseItemKind.Episode
                ],
                sortBy: [ItemSortBy.DateCreated, ItemSortBy.SortName],
                sortOrder: [SortOrder.Descending],
                fields: FEED_ITEM_FIELDS,
                enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
                imageTypeLimit: 1,
                enableUserData: true,
                limit: 500
            }, { signal })
        ]);

        const allVideos = videosRes.data.Items || [];
        const topics = buildLeafTopicEntries(
            entry.lib.Name || '',
            directItems,
            foldersRes.data.Items || [],
            allVideos
        );
        const rootVideos = directItems.filter(it => !it.IsFolder);

        return {
            mode: 'folders',
            playlists: [],
            topics,
            rootVideos,
            allVideos,
            totalCount: videosRes.data.TotalRecordCount ?? allVideos.length
        };
    }

    const directVideos = directItems.filter(it => !it.IsFolder);
    const totalCount = directRes.data.TotalRecordCount ?? directVideos.length;

    return {
        mode: totalCount <= FLAT_GRID_LIMIT ? 'grid' : 'strip',
        playlists: [],
        topics: [],
        rootVideos: [],
        allVideos: directVideos,
        totalCount
    };
}

async function fetchExtraShortsLibrary(
    api: NonNullable<ReturnType<typeof useApi>['api']>,
    userId: string,
    libId: string,
    signal: AbortSignal
): Promise<BaseItemDto[]> {
    const res = await getLibraryApi(api).getItems({
        userId,
        parentId: libId,
        recursive: true,
        includeItemTypes: [
            BaseItemKind.Video,
            BaseItemKind.Movie,
            BaseItemKind.Episode
        ],
        sortBy: [ItemSortBy.DateCreated, ItemSortBy.SortName],
        sortOrder: [SortOrder.Descending],
        fields: FEED_ITEM_FIELDS,
        enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
        imageTypeLimit: 1,
        enableUserData: true,
        limit: 250
    }, { signal });
    return (res.data.Items || []).filter(item => isExplicitShortSourceItem(item));
}

type ResumeCardProps = React.ComponentProps<typeof HomeVideoCard>;

interface HomeResumeSectionProps {
    entries: ResumeCardProps['entry'][];
    title: string;
    api: ResumeCardProps['api'];
    defaultServerId: ResumeCardProps['defaultServerId'];
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    shortIcon?: ShortFormatIcon;
    shortBadgeLabel?: string;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const RESUME_SECTION_STYLE = {
    ['--jf-hl-color' as string]: '#ff4e45',
    ['--jf-hl-rgb' as string]: '255, 0, 51',
    ['--jf-hl-strong' as string]: '#ff6b63'
};

const SHORTS_SECTION_STYLE = {
    ['--jf-hl-color' as string]: '#ff0033',
    ['--jf-hl-rgb' as string]: '255, 0, 51',
    ['--jf-hl-strong' as string]: '#ff6b6b'
};

const FB_REELS_SECTION_STYLE = {
    ['--jf-hl-color' as string]: '#1877f2',
    ['--jf-hl-rgb' as string]: '24, 119, 242',
    ['--jf-hl-strong' as string]: '#60a5fa'
};

export function shouldShowResumeSection(
    entryCount: number,
    statusFilter: StatusFilterValue,
    hideContinueWatching = false
): boolean {
    return !hideContinueWatching && entryCount > 0 && statusFilter === 'all';
}

const HomeResumeSection: FC<HomeResumeSectionProps> = ({
    entries,
    title,
    api,
    defaultServerId,
    publishedLabel,
    platformLabels,
    shortIcon,
    shortBadgeLabel,
    onPlay,
    onContextMenu
}) => (
    <section
        className='jf-hl-section'
        style={RESUME_SECTION_STYLE}
    >
        <div className='jf-hl-head'>
            <div className='jf-hl-title-link'>
                <span className='jf-hl-badge'>
                    <svg viewBox='0 0 24 24' width='18' height='18' fill='currentColor' aria-hidden='true'>
                        <path d='M8 5v14l11-7z' />
                    </svg>
                </span>
                <h2 className='jf-hl-title'>{title}</h2>
            </div>
        </div>
        <div className='jf-hl-strip'>
            {entries.map(entry => (
                <HomeVideoCard
                    key={`resume-${entry.item.Id}`}
                    entry={entry}
                    api={api}
                    defaultServerId={defaultServerId}
                    publishedLabel={publishedLabel}
                    platformLabels={platformLabels}
                    shortIcon={shortIcon}
                    shortBadgeLabel={shortBadgeLabel}
                    onPlay={onPlay}
                    onContextMenu={onContextMenu}
                    compact
                />
            ))}
        </div>
    </section>
);

interface SectionHeaderProps {
    label: string;
    appearance: ResolvedLibraryAppearance;
    collectionType: string | null | undefined;
    href: string;
    countText: string;
}

const SectionHeader: FC<SectionHeaderProps> = ({
    label,
    appearance,
    collectionType,
    href,
    countText
}) => (
    <div className='jf-hl-head'>
        <a href={href} className='jf-hl-title-link'>
            <span className='jf-hl-badge'>
                {renderLibraryGlyph(appearance.icon, collectionType, 18)}
            </span>
            <h2 className='jf-hl-title'>{label}</h2>
            {countText && <span className='jf-hl-count'>{countText}</span>}
            <span className='jf-hl-chevron' aria-hidden='true'>&rarr;</span>
        </a>
    </div>
);

interface AggregatedShortsSectionProps {
    entries: EnrichedVideoEntry[];
    shelfLabel: string;
    shortIcon?: ShortFormatIcon;
    viewAllLabel: string;
    api: ResumeCardProps['api'];
    defaultServerId: string;
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const AggregatedShortsSection: FC<AggregatedShortsSectionProps> = ({
    entries,
    shelfLabel,
    shortIcon,
    viewAllLabel,
    api,
    defaultServerId,
    publishedLabel,
    platformLabels,
    onPlay,
    onContextMenu
}) => {
    const shown = entries.slice(0, SHORTS_SHELF_LIMIT);
    const shortBadgeLabel = shelfLabel.toUpperCase();
    const sectionStyle = shortIcon === 'facebook-reels' ? FB_REELS_SECTION_STYLE : SHORTS_SECTION_STYLE;

    return (
        <section
            key='shorts-shelf-section'
            className='jf-hl-section'
            style={sectionStyle}
        >
            <div className='jf-hl-head'>
                <a href='#/shorts' className='jf-hl-title-link'>
                    <span className='jf-hl-badge'>
                        <ShortFormatLogoSvg size={18} icon={shortIcon} />
                    </span>
                    <h2 className='jf-hl-title'>{shelfLabel}</h2>
                    <span className='jf-hl-count'>{entries.length} clip</span>
                    <span className='jf-hl-chevron' aria-hidden='true'>&rarr;</span>
                </a>
            </div>
            <div className='jf-hl-shorts-strip'>
                {shown.map((ev, idx) => (
                    <HomeVideoCard
                        key={`home-short-${ev.item.Id || idx}`}
                        entry={ev}
                        api={api}
                        defaultServerId={defaultServerId}
                        publishedLabel={publishedLabel}
                        platformLabels={platformLabels}
                        shortIcon={shortIcon}
                        shortBadgeLabel={shortBadgeLabel}
                        onPlay={onPlay}
                        onContextMenu={onContextMenu}
                        compact
                        variant='short'
                        queueScope='home-shorts'
                        queueIndex={idx}
                    />
                ))}
                {entries.length > SHORTS_SHELF_LIMIT && (
                    <a href='#/shorts' className='jf-hl-more-card jf-hl-more-card--short'>
                        <span>{viewAllLabel} {entries.length} {shelfLabel}</span>
                        <span aria-hidden='true'>&rarr;</span>
                    </a>
                )}
            </div>
        </section>
    );
};

interface TopicCardsGridProps {
    topics: LeafTopicEntry[];
    libEntry: VisibleLibraryEntry;
    defaultServerId: string;
    isStatusFeedActive: boolean;
    statusFilter: StatusFilterValue;
    config: YouTubeWebConfig;
    statusFeed: ReturnType<typeof useStatusFeed>;
}

const TopicCardsGrid: FC<TopicCardsGridProps> = ({
    topics,
    libEntry,
    defaultServerId,
    isStatusFeedActive,
    statusFilter,
    config,
    statusFeed
}) => {
    const filteredTopics = topics.filter(topic => {
        if (!isStatusFeedActive || statusFilter === 'all') {
            return true;
        }
        const stats = computeTopicStatusStats(topic, isStatusFeedActive, config, statusFeed);
        return statusFilter === 'published' ? stats.pub > 0 : stats.unpub > 0;
    });

    if (filteredTopics.length === 0) {
        return null;
    }

    return (
        <div className='jf-hl-folders'>
            {filteredTopics.map(topic => {
                const stats = computeTopicStatusStats(topic, isStatusFeedActive, config, statusFeed);
                const topicUrl = `#/list?parentId=${topic.id}&serverId=${topic.folder.ServerId || defaultServerId}`;
                let countLabel = `${stats.total} video`;
                if (isStatusFeedActive && statusFilter === 'published') {
                    countLabel = `${stats.pub}/${stats.total} ${config.statusFeed?.publishedLabel || 'published'}`;
                } else if (isStatusFeedActive && statusFilter === 'unpublished') {
                    countLabel = `${stats.unpub} ${config.statusFeed?.unpublishedLabel || 'unpublished'}`;
                }

                return (
                    <a key={topic.id} href={topicUrl} className='jf-hl-folder-card'>
                        <div className='jf-hl-folder-meta'>
                            <span className='jf-hl-eyebrow'>{topic.eyebrow}</span>
                            <span className='jf-hl-folder-name'>{topic.title}</span>
                            <div className='jf-hl-sub-row'>
                                <span className='jf-hl-sub'>{countLabel}</span>
                                {isStatusFeedActive && statusFilter === 'all' && stats.fbReelsPub > 0 && (
                                    <span className='jf-hl-topic-fb-pill'>
                                        <FacebookReelsLogoSvg size={13} />
                                        <span>{stats.fbReelsPub} Reels</span>
                                    </span>
                                )}
                                {isStatusFeedActive && statusFilter === 'all' && stats.ytPub > 0 && (
                                    <span className='jf-hl-topic-yt-pill'>
                                        <YouTubeLogoSvg />
                                        <span>{stats.ytPub} YT</span>
                                    </span>
                                )}
                            </div>
                        </div>
                        <span className='jf-hl-folder-icon'>
                            {renderLibraryGlyph(libEntry.appearance.icon, libEntry.lib.CollectionType, 18)}
                        </span>
                    </a>
                );
            })}
        </div>
    );
};

interface PlaylistsSectionProps {
    playlistSection: SectionRenderItem;
    api: ResumeCardProps['api'];
    defaultServerId: string;
    title: string;
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const PlaylistsSection: FC<PlaylistsSectionProps> = ({
    playlistSection,
    api,
    defaultServerId,
    title,
    onContextMenu
}) => {
    const plLib = playlistSection.entry;
    const playlists = playlistSection.data?.playlists || [];
    const plUrl = `#/list?parentId=${plLib.lib.Id}&serverId=${plLib.lib.ServerId || defaultServerId}`;

    return (
        <section
            key={`section-${plLib.appearance.id}`}
            className='jf-hl-section'
            style={getCategoryStyle(plLib.appearance)}
        >
            <SectionHeader
                label={title}
                appearance={plLib.appearance}
                collectionType={CollectionType.Playlists}
                href={plUrl}
                countText={`${playlists.length}`}
            />
            <div className='jf-hl-playlists'>
                {playlists.map(playlist => {
                    const plId = playlist.Id || '';
                    const serverId = playlist.ServerId || defaultServerId;
                    const url = appRouter.getRouteUrl(playlist, { serverId });
                    const thumbUrl = getCardThumbnailUrl(api, playlist);
                    const count = playlist.RecursiveItemCount ?? playlist.ChildCount ?? 0;

                    return (
                        <article key={plId} className='jf-hl-playlist-card'>
                            <a href={url} className='jf-hl-thumb-link'>
                                {thumbUrl ? (
                                    <img
                                        src={thumbUrl}
                                        alt={playlist.Name || ''}
                                        loading='lazy'
                                        decoding='async'
                                        className='jf-hl-thumb-img'
                                    />
                                ) : (
                                    <div className='jf-hl-thumb-placeholder'>
                                        {renderLibraryGlyph('playlist', CollectionType.Playlists, 28)}
                                    </div>
                                )}
                                <span className='jf-hl-duration'>
                                    {count > 0 ? `${count} video` : title}
                                </span>
                            </a>

                            <div className='jf-hl-video-meta'>
                                <a href={url} className='jf-hl-video-title' title={playlist.Name || undefined}>
                                    {playlist.Name || 'Playlist'}
                                </a>
                                <button
                                    type='button'
                                    data-item-id={plId}
                                    onClick={onContextMenu}
                                    className='jf-hl-menu-btn'
                                    aria-label='More options'
                                    title='More options'
                                >
                                    <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                                        <path d='M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z' />
                                    </svg>
                                </button>
                            </div>
                        </article>
                    );
                })}
            </div>
        </section>
    );
};

type EnrichFn = (
    item: BaseItemDto,
    libEntry: VisibleLibraryEntry,
    forceShort?: boolean
) => EnrichedVideoEntry;

type StatusFeedData = ReturnType<typeof useStatusFeed>;
type YouTubeConfigData = YouTubeWebConfig;

function buildVisibleLibraries(
    items: BaseItemDto[],
    config: YouTubeConfigData
): VisibleLibraryEntry[] {
    return items
        .filter(lib => Boolean(lib.Id) && !isLibraryHidden(lib.Id, config))
        .map((lib, idx) => ({
            lib,
            appearance: resolveLibraryAppearance(lib, config, idx),
            isPlaylists: lib.CollectionType === CollectionType.Playlists,
            idx
        }))
        .sort((a, b) => (
            a.appearance.order !== b.appearance.order ?
                a.appearance.order - b.appearance.order :
                a.idx - b.idx
        ))
        .map(entry => ({
            lib: entry.lib,
            appearance: entry.appearance,
            isPlaylists: entry.isPlaylists
        }));
}

function buildNormalizedIdSet(ids: Iterable<string | null | undefined>): Set<string> {
    const set = new Set<string>();
    for (const id of ids) {
        const norm = normalizeId(id);
        if (norm) {
            set.add(norm);
        }
    }
    return set;
}

function buildLibByIdMap(
    visibleLibraries: VisibleLibraryEntry[],
    extraShortsLibraries: VisibleLibraryEntry[]
): Map<string, VisibleLibraryEntry> {
    const map = new Map<string, VisibleLibraryEntry>();
    for (const entry of [...visibleLibraries, ...extraShortsLibraries]) {
        if (entry.lib.Id) {
            map.set(normalizeId(entry.lib.Id), entry);
        }
    }
    return map;
}

function buildExtraShortEntries(
    extraShortsLibraries: VisibleLibraryEntry[],
    extraShortsItems: (BaseItemDto[] | undefined)[],
    buildEnrichedEntry: EnrichFn
): EnrichedVideoEntry[] {
    const result: EnrichedVideoEntry[] = [];
    extraShortsLibraries.forEach((libEntry, idx) => {
        for (const item of extraShortsItems[idx] || []) {
            result.push(buildEnrichedEntry(item, libEntry, true));
        }
    });
    return result;
}

function buildResumeEntries(params: {
    rawItems: BaseItemDto[];
    hiddenSet: Set<string>;
    extraShortsIdSet: Set<string>;
    libByIdMap: Map<string, VisibleLibraryEntry>;
    fallbackLibEntry: VisibleLibraryEntry | undefined;
    buildEnrichedEntry: EnrichFn;
    matchesFormat: (isShort: boolean) => boolean;
}): EnrichedVideoEntry[] {
    const {
        rawItems,
        hiddenSet,
        extraShortsIdSet,
        libByIdMap,
        fallbackLibEntry,
        buildEnrichedEntry,
        matchesFormat
    } = params;
    const result: EnrichedVideoEntry[] = [];

    for (const item of rawItems) {
        const parentNorm = normalizeId(item.ParentId);
        const isAllowedHiddenShort = Boolean(parentNorm && extraShortsIdSet.has(parentNorm));
        if (parentNorm && hiddenSet.has(parentNorm) && !isAllowedHiddenShort) {
            continue;
        }
        const matchedLib = (parentNorm && libByIdMap.get(parentNorm)) || fallbackLibEntry;
        if (!matchedLib) {
            continue;
        }
        const entry = buildEnrichedEntry(item, matchedLib);
        if (matchesFormat(entry.isShort)) {
            result.push(entry);
        }
    }

    return result;
}

function buildLibraryShortsQueues(params: {
    librarySections: SectionRenderItem[];
    isStatusFeedActive: boolean;
    config: YouTubeConfigData;
    statusFeed: StatusFeedData;
    matchesStatus: (state: VideoStatusState) => boolean;
}): Map<string, BaseItemDto[]> {
    const { librarySections, isStatusFeedActive, config, statusFeed, matchesStatus } = params;
    const map = new Map<string, BaseItemDto[]>();

    if (config.shorts?.enabled === false) {
        return map;
    }

    for (const sec of librarySections) {
        if (sec.entry.isPlaylists || !sec.data) {
            continue;
        }
        const shorts = sec.data.allVideos.filter(v => {
            if (!isJellyfinItemShort(v)) {
                return false;
            }
            const st = getStatusForPath(v.Path, isStatusFeedActive, config, statusFeed);
            return matchesStatus(st.statusState);
        });
        if (shorts.length > 0) {
            map.set(`lib-${sec.entry.appearance.id}`, shorts);
        }
    }

    return map;
}

function sectionHasMatchingShorts(
    data: LibrarySectionData,
    entry: VisibleLibraryEntry,
    buildEnrichedEntry: EnrichFn,
    matchesStatus: (state: VideoStatusState) => boolean
): boolean {
    const { shortVideos } = classifyVideosByFormat(data.allVideos);
    return shortVideos
        .map(v => buildEnrichedEntry(v, entry, true))
        .some(ev => matchesStatus(ev.statusState));
}

function sectionHasMatchingTopics(
    topics: LeafTopicEntry[],
    isStatusFeedActive: boolean,
    statusFilter: StatusFilterValue,
    config: YouTubeConfigData,
    statusFeed: StatusFeedData
): boolean {
    return topics.some(topic => {
        if (!isStatusFeedActive || statusFilter === 'all') {
            return true;
        }
        const stats = computeTopicStatusStats(topic, isStatusFeedActive, config, statusFeed);
        return statusFilter === 'published' ? stats.pub > 0 : stats.unpub > 0;
    });
}

interface HomeTopFiltersProps {
    hasBothFormats: boolean;
    showStatusBar: boolean;
    formatFilter: VideoFormatFilterValue;
    statusFilter: StatusFilterValue;
    formatCounts: { all: number; long: number; short: number };
    statusCounts: { all: number; unpublished: number; published: number };
    config: YouTubeConfigData;
    isVi: boolean;
    onFormatChange: (nextFilter: VideoFormatFilterValue) => void;
    onStatusChange: (nextFilter: StatusFilterValue) => void;
}

const HomeTopFilters: FC<HomeTopFiltersProps> = ({
    hasBothFormats,
    showStatusBar,
    formatFilter,
    statusFilter,
    formatCounts,
    statusCounts,
    config,
    isVi,
    onFormatChange,
    onStatusChange
}) => (
    <div className='jf-hl-top-filter'>
        {hasBothFormats && (
            <FormatFilterBar
                value={formatFilter}
                onChange={onFormatChange}
                counts={formatCounts}
                allLabel={isVi ? 'Tất cả' : 'All'}
                longLabel={isVi ? 'Video dài' : 'Videos'}
                shortLabel={config.shorts?.label || 'Shorts'}
                compact
            />
        )}
        {showStatusBar && (
            <StatusFilterBar
                value={statusFilter}
                onChange={onStatusChange}
                counts={statusCounts}
                allLabel={config.statusFeed?.allLabel || (isVi ? 'Tất cả' : 'All')}
                unpublishedLabel={config.statusFeed?.unpublishedLabel || 'Unpublished'}
                publishedLabel={config.statusFeed?.publishedLabel || 'Published'}
                feedLabel={config.statusFeed?.label}
                compact
            />
        )}
    </div>
);

interface FolderLibrarySectionProps {
    entry: VisibleLibraryEntry;
    data: LibrarySectionData;
    libRoute: string;
    api: ResumeCardProps['api'];
    defaultServerId: string;
    isStatusFeedActive: boolean;
    statusFilter: StatusFilterValue;
    formatFilter: VideoFormatFilterValue;
    config: YouTubeConfigData;
    statusFeed: StatusFeedData;
    buildEnrichedEntry: EnrichFn;
    matchesStatus: (state: VideoStatusState) => boolean;
    matchesFormat: (isShort: boolean) => boolean;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const FolderLibrarySection: FC<FolderLibrarySectionProps> = ({
    entry,
    data,
    libRoute,
    api,
    defaultServerId,
    isStatusFeedActive,
    statusFilter,
    formatFilter,
    config,
    statusFeed,
    buildEnrichedEntry,
    matchesStatus,
    matchesFormat,
    onPlay,
    onContextMenu
}) => {
    if (formatFilter === 'short' && !sectionHasMatchingShorts(data, entry, buildEnrichedEntry, matchesStatus)) {
        return null;
    }

    const rootVideos = data.rootVideos
        .map(v => buildEnrichedEntry(v, entry))
        .filter(ev => matchesStatus(ev.statusState) && matchesFormat(ev.isShort));
    const hasTopics = sectionHasMatchingTopics(data.topics, isStatusFeedActive, statusFilter, config, statusFeed);

    if (!hasTopics && rootVideos.length === 0) {
        return null;
    }

    return (
        <section
            className='jf-hl-section'
            style={getCategoryStyle(entry.appearance)}
        >
            <SectionHeader
                label={entry.appearance.label}
                appearance={entry.appearance}
                collectionType={entry.lib.CollectionType}
                href={libRoute}
                countText={data.totalCount > 0 ? `${data.totalCount} video` : ''}
            />
            {hasTopics && (
                <TopicCardsGrid
                    topics={data.topics}
                    libEntry={entry}
                    defaultServerId={defaultServerId}
                    isStatusFeedActive={isStatusFeedActive}
                    statusFilter={statusFilter}
                    config={config}
                    statusFeed={statusFeed}
                />
            )}
            {rootVideos.length > 0 && (
                <div className='jf-hl-videos'>
                    {rootVideos.map(ev => (
                        <HomeVideoCard
                            key={ev.item.Id || ''}
                            entry={ev}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={config.statusFeed?.publishedLabel}
                            platformLabels={config.statusFeed?.platformLabels}
                            shortIcon={config.shorts?.icon}
                            shortBadgeLabel={(config.shorts?.label || 'Shorts').toUpperCase()}
                            onPlay={onPlay}
                            onContextMenu={onContextMenu}
                        />
                    ))}
                </div>
            )}
        </section>
    );
};

interface FlatLibrarySectionProps {
    entry: VisibleLibraryEntry;
    data: LibrarySectionData;
    libRoute: string;
    api: ResumeCardProps['api'];
    defaultServerId: string;
    statusFilter: StatusFilterValue;
    formatFilter: VideoFormatFilterValue;
    isShortsEnabled: boolean;
    viewAllLabel: string;
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    shortIcon?: ShortFormatIcon;
    shortsLabel?: string;
    buildEnrichedEntry: EnrichFn;
    matchesStatus: (state: VideoStatusState) => boolean;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const FlatLibrarySection: FC<FlatLibrarySectionProps> = ({
    entry,
    data,
    libRoute,
    api,
    defaultServerId,
    statusFilter,
    formatFilter,
    isShortsEnabled,
    viewAllLabel,
    publishedLabel,
    platformLabels,
    shortIcon,
    shortsLabel = 'Shorts',
    buildEnrichedEntry,
    matchesStatus,
    onPlay,
    onContextMenu
}) => {
    const statusMatched = data.allVideos
        .map(v => buildEnrichedEntry(v, entry))
        .filter(ev => matchesStatus(ev.statusState));
    const longEntries = isShortsEnabled && formatFilter === 'short' ?
        [] :
        statusMatched.filter(ev => !ev.isShort);
    const shortEntries = !isShortsEnabled || formatFilter === 'long' ?
        [] :
        statusMatched.filter(ev => ev.isShort);

    if (longEntries.length === 0 && shortEntries.length === 0) {
        return null;
    }

    const isStrip = longEntries.length > FLAT_GRID_LIMIT || (data.mode === 'strip' && shortEntries.length === 0);
    const shownLong = isStrip ? longEntries.slice(0, STRIP_DISPLAY_LIMIT) : longEntries;
    const shortBadgeLabel = shortsLabel.toUpperCase();
    const countText = buildFlatCountText(
        longEntries.length,
        shortEntries.length,
        data.totalCount,
        statusFilter !== 'all' || (isShortsEnabled && formatFilter !== 'all'),
        shortsLabel
    );
    const queueScope = `lib-${entry.appearance.id}`;

    return (
        <section
            className='jf-hl-section'
            style={getCategoryStyle(entry.appearance)}
        >
            <SectionHeader
                label={entry.appearance.label}
                appearance={entry.appearance}
                collectionType={entry.lib.CollectionType}
                href={libRoute}
                countText={countText}
            />

            {shownLong.length > 0 && (
                <div className={isStrip ? 'jf-hl-strip' : 'jf-hl-videos'}>
                    {shownLong.map(ev => (
                        <HomeVideoCard
                            key={ev.item.Id || ''}
                            entry={ev}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={publishedLabel}
                            platformLabels={platformLabels}
                            shortIcon={shortIcon}
                            shortBadgeLabel={shortBadgeLabel}
                            onPlay={onPlay}
                            onContextMenu={onContextMenu}
                            compact={isStrip}
                        />
                    ))}
                    {isStrip && longEntries.length > STRIP_DISPLAY_LIMIT && (
                        <a href={libRoute} className='jf-hl-more-card'>
                            <span>{viewAllLabel} {longEntries.length} video</span>
                            <span aria-hidden='true'>&rarr;</span>
                        </a>
                    )}
                </div>
            )}

            {shortEntries.length > 0 && (
                <div className='jf-hl-shorts-sub'>
                    {longEntries.length > 0 && (
                        <div className='jf-hl-subhead'>
                            <ShortFormatLogoSvg size={15} icon={shortIcon} />
                            <span>{shortsLabel}</span>
                            <span className='jf-hl-subhead-count'>{shortEntries.length}</span>
                        </div>
                    )}
                    <div className='jf-hl-shorts-strip'>
                        {shortEntries.map((ev, idx) => (
                            <HomeVideoCard
                                key={ev.item.Id || `${queueScope}-${idx}`}
                                entry={ev}
                                api={api}
                                defaultServerId={defaultServerId}
                                publishedLabel={publishedLabel}
                                platformLabels={platformLabels}
                                shortIcon={shortIcon}
                                shortBadgeLabel={shortBadgeLabel}
                                onPlay={onPlay}
                                onContextMenu={onContextMenu}
                                compact
                                variant='short'
                                queueScope={queueScope}
                                queueIndex={idx}
                            />
                        ))}
                    </div>
                </div>
            )}
        </section>
    );
};

async function fetchSectionOrEmpty(
    api: ResumeCardProps['api'],
    userId: string | undefined,
    entry: VisibleLibraryEntry,
    signal: AbortSignal
): Promise<LibrarySectionData> {
    if (!api || !userId || !entry.lib.Id) {
        return {
            mode: 'grid',
            playlists: [],
            topics: [],
            rootVideos: [],
            allVideos: [],
            totalCount: 0
        };
    }
    return fetchSingleLibrarySection(api, userId, entry, signal);
}

async function fetchExtraShortsOrEmpty(
    api: ResumeCardProps['api'],
    userId: string | undefined,
    libId: string | null | undefined,
    signal: AbortSignal
): Promise<BaseItemDto[]> {
    if (!api || !userId || !libId) {
        return [];
    }
    return fetchExtraShortsLibrary(api, userId, libId, signal);
}

async function fetchHomeResumeItems(
    api: ResumeCardProps['api'],
    userId: string | undefined,
    signal: AbortSignal
): Promise<BaseItemDto[]> {
    if (!api || !userId) {
        return [];
    }
    const res = await getLibraryApi(api).getResumeItems({
        userId,
        limit: 12,
        mediaTypes: [MediaType.Video],
        fields: FEED_ITEM_FIELDS,
        enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
        imageTypeLimit: 1,
        enableUserData: true
    }, { signal });
    return res.data.Items || [];
}

function runHomeCardPlay(
    event: React.MouseEvent<HTMLAnchorElement>,
    allKnownItemsById: Map<string, BaseItemDto>,
    filteredAggregatedShorts: EnrichedVideoEntry[],
    libraryShortsQueues: Map<string, BaseItemDto[]>,
    shortsEnabled: boolean
): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
    }
    const itemId = event.currentTarget.dataset.itemId;
    const item = itemId ? allKnownItemsById.get(itemId) : undefined;
    if (!item) {
        return;
    }
    event.preventDefault();

    const queueScope = event.currentTarget.dataset.queueScope;
    const queueIndexRaw = event.currentTarget.dataset.queueIndex;
    const queueIndex = queueIndexRaw ? parseInt(queueIndexRaw, 10) : -1;
    const payload = resolveHomeCardPlayPayload(
        item,
        queueScope,
        queueIndex,
        filteredAggregatedShorts,
        libraryShortsQueues,
        shortsEnabled
    );

    void playbackManager.play({
        ...payload,
        fullscreen: true
    });
}

function runHomeCardMenu(
    event: React.MouseEvent<HTMLButtonElement>,
    allKnownItemsById: Map<string, BaseItemDto>,
    user: ReturnType<typeof useApi>['user']
): void {
    event.preventDefault();
    event.stopPropagation();

    const itemId = event.currentTarget.dataset.itemId;
    const item = itemId ? allKnownItemsById.get(itemId) : undefined;
    if (!item) {
        return;
    }

    void itemContextMenu.show({
        item,
        play: true,
        queue: true,
        playAllFromHere: false,
        queueAllFromHere: false,
        user,
        positionTo: event.currentTarget
    }).then((result: { updated?: boolean; deleted?: boolean } | undefined) => {
        if (result?.updated || result?.deleted) {
            void queryClient.invalidateQueries({ queryKey: ['YouTubeHome'] });
        }
    }).catch(() => {
        // Ignore dismissed menu
    });
}

function renderSingleLibrarySection(params: {
    sec: SectionRenderItem;
    api: ResumeCardProps['api'];
    defaultServerId: string;
    isStatusFeedActive: boolean;
    statusFilter: StatusFilterValue;
    formatFilter: VideoFormatFilterValue;
    viewAllLabel: string;
    config: YouTubeConfigData;
    statusFeed: StatusFeedData;
    buildEnrichedEntry: EnrichFn;
    matchesStatus: (state: VideoStatusState) => boolean;
    matchesFormat: (isShort: boolean) => boolean;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}): React.JSX.Element | null {
    const {
        sec,
        api,
        defaultServerId,
        isStatusFeedActive,
        statusFilter,
        formatFilter,
        viewAllLabel,
        config,
        statusFeed,
        buildEnrichedEntry,
        matchesStatus,
        matchesFormat,
        onPlay,
        onContextMenu
    } = params;
    if (sec.entry.isPlaylists || !sec.data) {
        return null;
    }
    const { entry, data } = sec;
    const libRoute = `#${appRouter.getRouteUrl(entry.lib, { context: entry.lib.CollectionType }).replace(/^#/, '')}`;
    return data.mode === 'folders' ? (
        <FolderLibrarySection
            key={`section-${entry.appearance.id}`}
            entry={entry}
            data={data}
            libRoute={libRoute}
            api={api}
            defaultServerId={defaultServerId}
            isStatusFeedActive={isStatusFeedActive}
            statusFilter={statusFilter}
            formatFilter={formatFilter}
            config={config}
            statusFeed={statusFeed}
            buildEnrichedEntry={buildEnrichedEntry}
            matchesStatus={matchesStatus}
            matchesFormat={matchesFormat}
            onPlay={onPlay}
            onContextMenu={onContextMenu}
        />
    ) : (
        <FlatLibrarySection
            key={`section-${entry.appearance.id}`}
            entry={entry}
            data={data}
            libRoute={libRoute}
            api={api}
            defaultServerId={defaultServerId}
            statusFilter={statusFilter}
            formatFilter={formatFilter}
            isShortsEnabled={config.shorts?.enabled !== false}
            viewAllLabel={viewAllLabel}
            publishedLabel={config.statusFeed?.publishedLabel}
            platformLabels={config.statusFeed?.platformLabels}
            shortIcon={config.shorts?.icon}
            shortsLabel={config.shorts?.label || 'Shorts'}
            buildEnrichedEntry={buildEnrichedEntry}
            matchesStatus={matchesStatus}
            onPlay={onPlay}
            onContextMenu={onContextMenu}
        />
    );
}

function buildHomeSectionElements(params: {
    api: ResumeCardProps['api'];
    defaultServerId: string;
    config: YouTubeConfigData;
    statusFeed: StatusFeedData;
    isStatusFeedActive: boolean;
    statusFilter: StatusFilterValue;
    formatFilter: VideoFormatFilterValue;
    resumeEntries: EnrichedVideoEntry[];
    filteredAggregatedShorts: EnrichedVideoEntry[];
    playlistSection: SectionRenderItem | undefined;
    librarySections: SectionRenderItem[];
    tContinueWatching: string;
    tPlaylistsTitle: string;
    tViewAll: string;
    buildEnrichedEntry: EnrichFn;
    matchesStatus: (state: VideoStatusState) => boolean;
    matchesFormat: (isShort: boolean) => boolean;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}): React.JSX.Element[] {
    const {
        api,
        defaultServerId,
        config,
        statusFeed,
        isStatusFeedActive,
        statusFilter,
        formatFilter,
        resumeEntries,
        filteredAggregatedShorts,
        playlistSection,
        librarySections,
        tContinueWatching,
        tPlaylistsTitle,
        tViewAll,
        buildEnrichedEntry,
        matchesStatus,
        matchesFormat,
        onPlay,
        onContextMenu
    } = params;

    const hideContinueWatching = Boolean(config.ui?.hideContinueWatching);
    const isShortsEnabled = config.shorts?.enabled !== false;
    const effectiveFormatFilter: VideoFormatFilterValue = isShortsEnabled ? formatFilter : 'all';
    const shortsLabel = config.shorts?.label || 'Shorts';
    const shortIcon = config.shorts?.icon;
    const platformLabels = config.statusFeed?.platformLabels;

    const showResume = shouldShowResumeSection(resumeEntries.length, statusFilter, hideContinueWatching);
    const resumeSectionEl = showResume ? (
        <HomeResumeSection
            key='section-resume'
            entries={resumeEntries}
            title={tContinueWatching}
            api={api}
            defaultServerId={defaultServerId}
            publishedLabel={config.statusFeed?.publishedLabel}
            platformLabels={platformLabels}
            shortIcon={shortIcon}
            shortBadgeLabel={shortsLabel.toUpperCase()}
            onPlay={onPlay}
            onContextMenu={onContextMenu}
        />
    ) : null;

    const showShortsShelf = isShortsEnabled
        && config.shorts?.showHomeShelf !== false
        && effectiveFormatFilter !== 'long'
        && filteredAggregatedShorts.length > 0;
    const shortsShelfEl = showShortsShelf ? (
        <AggregatedShortsSection
            key='section-shorts-shelf'
            entries={filteredAggregatedShorts}
            shelfLabel={shortsLabel}
            shortIcon={shortIcon}
            viewAllLabel={tViewAll}
            api={api}
            defaultServerId={defaultServerId}
            publishedLabel={config.statusFeed?.publishedLabel}
            platformLabels={platformLabels}
            onPlay={onPlay}
            onContextMenu={onContextMenu}
        />
    ) : null;

    const showPlaylists = Boolean(
        playlistSection?.data
        && playlistSection.data.playlists.length > 0
        && statusFilter === 'all'
        && effectiveFormatFilter !== 'short'
    );
    const playlistsEl = showPlaylists && playlistSection ? (
        <PlaylistsSection
            key={`section-${playlistSection.entry.appearance.id}`}
            playlistSection={playlistSection}
            api={api}
            defaultServerId={defaultServerId}
            title={tPlaylistsTitle}
            onContextMenu={onContextMenu}
        />
    ) : null;

    const librarySectionEls = librarySections.map(sec => renderSingleLibrarySection({
        sec,
        api,
        defaultServerId,
        isStatusFeedActive,
        statusFilter,
        formatFilter: effectiveFormatFilter,
        viewAllLabel: tViewAll,
        config,
        statusFeed,
        buildEnrichedEntry,
        matchesStatus,
        matchesFormat,
        onPlay,
        onContextMenu
    }));

    return (
        effectiveFormatFilter === 'short' ?
            [ resumeSectionEl, shortsShelfEl, ...librarySectionEls ] :
            [ resumeSectionEl, playlistsEl, shortsShelfEl, ...librarySectionEls ]
    ).filter((el): el is React.JSX.Element => Boolean(el));
}

export const YouTubeHome: FC = () => {
    const { api, user, __legacyApiClient__ } = useApi();
    const { config, loaded: isConfigLoaded } = useYouTubeConfigStatus();
    const statusFeed = useStatusFeed(config);
    const { data: userViewsData, isPending: isViewsPending } = useUserViews({ userId: user?.Id });
    const [ statusFilter, setStatusFilter ] = useState<StatusFilterValue>(() => readInitialStatusFilter());
    const [ formatFilter, setFormatFilter ] = useState<VideoFormatFilterValue>(() => readInitialFormatFilter());

    const hideContinueWatching = Boolean(config.ui?.hideContinueWatching);
    const isShortsEnabled = config.shorts?.enabled !== false;
    const effectiveFormatFilter: VideoFormatFilterValue = isShortsEnabled ? formatFilter : 'all';

    const isVi = isVietnameseLocale();
    const tContinueWatching = globalize.translate('HeaderContinueWatching') || (isVi ? 'Tiếp tục xem' : 'Continue Watching');
    const tPlaylistsTitle = globalize.translate('Playlists') || 'Playlists';
    const tViewAll = isVi ? 'Xem tất cả' : 'View all';

    useEffect(() => {
        const handleRefresh = () => {
            void queryClient.invalidateQueries({ queryKey: ['YouTubeHome'] });
        };

        Events.on(playbackManager, 'playbackstop', handleRefresh);
        Events.on(document, EventType.REFRESH_NEEDED, handleRefresh);

        return () => {
            Events.off(playbackManager, 'playbackstop', handleRefresh);
            Events.off(document, EventType.REFRESH_NEEDED, handleRefresh);
        };
    }, []);

    const visibleLibraries = useMemo<VisibleLibraryEntry[]>(
        () => buildVisibleLibraries(userViewsData?.Items || [], config),
        [ userViewsData, config ]
    );

    const hiddenSet = useMemo(
        () => buildNormalizedIdSet(config.hiddenLibraryIds || []),
        [ config.hiddenLibraryIds ]
    );

    const extraShortsLibraries = useMemo<VisibleLibraryEntry[]>(() => {
        if (!isConfigLoaded || !isShortsEnabled) {
            return [];
        }
        return collectExtraShortsLibraries(userViewsData?.Items || [], visibleLibraries, config);
    }, [ config, isConfigLoaded, isShortsEnabled, userViewsData, visibleLibraries ]);

    const extraShortsIdSet = useMemo(
        () => buildNormalizedIdSet(extraShortsLibraries.map(entry => entry.lib.Id)),
        [ extraShortsLibraries ]
    );

    const sectionQueries = useQueries({
        queries: visibleLibraries.map(entry => ({
            queryKey: ['YouTubeHome', 'Section', user?.Id, entry.lib.Id, entry.isPlaylists],
            queryFn: async ({ signal }: { signal: AbortSignal }) => fetchSectionOrEmpty(api, user?.Id, entry, signal),
            enabled: Boolean(api && user?.Id && entry.lib.Id),
            staleTime: 60000,
            refetchOnWindowFocus: false
        }))
    });

    const extraShortsQueries = useQueries({
        queries: extraShortsLibraries.map(entry => ({
            queryKey: ['YouTubeHome', 'ExtraShorts', user?.Id, entry.lib.Id],
            queryFn: async ({ signal }: { signal: AbortSignal }) => fetchExtraShortsOrEmpty(api, user?.Id, entry.lib.Id, signal),
            enabled: Boolean(api && user?.Id && entry.lib.Id && isConfigLoaded && isShortsEnabled),
            staleTime: 60000,
            refetchOnWindowFocus: false
        }))
    });

    const resumeQuery = useQuery({
        queryKey: ['YouTubeHome', 'Resume', user?.Id],
        queryFn: async ({ signal }) => fetchHomeResumeItems(api, user?.Id, signal),
        enabled: Boolean(api && user?.Id && isConfigLoaded && !hideContinueWatching),
        staleTime: 60000,
        refetchOnWindowFocus: false
    });

    const librarySections = useMemo<SectionRenderItem[]>(
        () => visibleLibraries.map((entry, idx) => ({
            entry,
            data: sectionQueries[idx]?.data
        })),
        [ visibleLibraries, sectionQueries ]
    );

    const playlistSection = useMemo(
        () => librarySections.find(sec => sec.entry.isPlaylists),
        [ librarySections ]
    );

    const defaultServerId = __legacyApiClient__?.serverId() || '';
    const statusFeedUrl = (config.statusFeed?.url || '').trim();
    const isStatusFeedActive = Boolean(statusFeedUrl) && statusFeed.loaded;

    const buildEnrichedEntry = useCallback<EnrichFn>((
        item,
        libEntry,
        forceShort
    ) => {
        const st = getStatusForPath(item.Path, isStatusFeedActive, config, statusFeed);
        return {
            item,
            lib: libEntry.lib,
            appearance: libEntry.appearance,
            statusInfo: st.statusInfo,
            statusState: st.statusState,
            isShort: isShortsEnabled && (Boolean(forceShort) || isJellyfinItemShort(item))
        };
    }, [ config, isShortsEnabled, isStatusFeedActive, statusFeed ]);

    const libByIdMap = useMemo(
        () => buildLibByIdMap(visibleLibraries, extraShortsLibraries),
        [ extraShortsLibraries, visibleLibraries ]
    );

    const fallbackLibEntry = useMemo<VisibleLibraryEntry | undefined>(
        () => visibleLibraries.find(entry => !entry.isPlaylists) || visibleLibraries[0],
        [ visibleLibraries ]
    );

    const extraShortEntries = useMemo<EnrichedVideoEntry[]>(
        () => (isConfigLoaded && isShortsEnabled ?
            buildExtraShortEntries(
                extraShortsLibraries,
                extraShortsQueries.map(q => q.data),
                buildEnrichedEntry
            ) :
            []),
        [ buildEnrichedEntry, extraShortsLibraries, extraShortsQueries, isConfigLoaded, isShortsEnabled ]
    );

    const aggregatedShorts = useMemo<EnrichedVideoEntry[]>(
        () => computeAggregatedShorts(
            librarySections,
            extraShortEntries,
            buildEnrichedEntry,
            isConfigLoaded && isShortsEnabled
        ),
        [ buildEnrichedEntry, extraShortEntries, isConfigLoaded, isShortsEnabled, librarySections ]
    );

    const matchesStatus = useCallback(
        (state: VideoStatusState) => (!isStatusFeedActive || statusFilter === 'all' ? true : state === statusFilter),
        [ isStatusFeedActive, statusFilter ]
    );

    const matchesFormat = useCallback((isShort: boolean) => {
        if (!isShortsEnabled || effectiveFormatFilter === 'all') {
            return true;
        }
        return effectiveFormatFilter === 'short' ? isShort : !isShort;
    }, [ effectiveFormatFilter, isShortsEnabled ]);

    const filteredAggregatedShorts = useMemo(
        () => aggregatedShorts.filter(entry => matchesStatus(entry.statusState)),
        [ aggregatedShorts, matchesStatus ]
    );

    const resumeEntries = useMemo<EnrichedVideoEntry[]>(() => {
        if (!isConfigLoaded || hideContinueWatching) {
            return [];
        }
        return buildResumeEntries({
            rawItems: resumeQuery.data || [],
            hiddenSet,
            extraShortsIdSet,
            libByIdMap,
            fallbackLibEntry,
            buildEnrichedEntry,
            matchesFormat
        });
    }, [
        buildEnrichedEntry,
        extraShortsIdSet,
        fallbackLibEntry,
        hiddenSet,
        hideContinueWatching,
        isConfigLoaded,
        libByIdMap,
        matchesFormat,
        resumeQuery.data
    ]);

    const formatCounts = useMemo(
        () => computeFormatCounts(librarySections, extraShortEntries, isShortsEnabled),
        [ extraShortEntries, isShortsEnabled, librarySections ]
    );

    const statusCounts = useMemo(
        () => computeStatusCounts(
            librarySections,
            extraShortEntries,
            effectiveFormatFilter,
            isStatusFeedActive,
            config,
            statusFeed
        ),
        [ config, effectiveFormatFilter, extraShortEntries, isStatusFeedActive, librarySections, statusFeed ]
    );

    const libraryShortsQueues = useMemo(
        () => buildLibraryShortsQueues({
            librarySections,
            isStatusFeedActive,
            config,
            statusFeed,
            matchesStatus
        }),
        [ config, isStatusFeedActive, librarySections, matchesStatus, statusFeed ]
    );

    const allKnownItemsById = useMemo(
        () => collectKnownItems(resumeEntries, librarySections, extraShortEntries),
        [ extraShortEntries, librarySections, resumeEntries ]
    );

    const handleStatusFilterChange = useCallback((nextFilter: StatusFilterValue) => {
        setStatusFilter(nextFilter);
        writeStatusFilter(nextFilter);
    }, []);

    const handleFormatFilterChange = useCallback((nextFilter: VideoFormatFilterValue) => {
        setFormatFilter(nextFilter);
        writeFormatFilter(nextFilter);
    }, []);

    const handleCardPlayClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
        runHomeCardPlay(event, allKnownItemsById, filteredAggregatedShorts, libraryShortsQueues, isShortsEnabled);
    }, [ allKnownItemsById, filteredAggregatedShorts, isShortsEnabled, libraryShortsQueues ]);

    const handleCardMenuClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        runHomeCardMenu(event, allKnownItemsById, user);
    }, [ allKnownItemsById, user ]);

    const isInitialLoading = !isConfigLoaded
        || isViewsPending
        || (visibleLibraries.length > 0 && sectionQueries.every(q => q.isPending && !q.data));

    if (isInitialLoading) {
        return (
            <div className='jf-hl-root'>
                <div className='jf-hl-topics'>
                    {SKELETON_IDS.map(id => (
                        <div key={id} className='jf-hl-skeleton-card' />
                    ))}
                </div>
            </div>
        );
    }

    const hasBothFormats = isShortsEnabled && formatCounts.long > 0 && formatCounts.short > 0;
    const showStatusBar = isStatusFeedActive
        && (statusCounts.published + statusCounts.unpublished > 0 || statusFilter !== 'all');
    const sectionsOut = buildHomeSectionElements({
        api,
        defaultServerId,
        config,
        statusFeed,
        isStatusFeedActive,
        statusFilter,
        formatFilter: effectiveFormatFilter,
        resumeEntries,
        filteredAggregatedShorts,
        playlistSection,
        librarySections,
        tContinueWatching,
        tPlaylistsTitle,
        tViewAll,
        buildEnrichedEntry,
        matchesStatus,
        matchesFormat,
        onPlay: handleCardPlayClick,
        onContextMenu: handleCardMenuClick
    });

    return (
        <div className='jf-hl-root'>
            {(hasBothFormats || showStatusBar) && (
                <HomeTopFilters
                    hasBothFormats={hasBothFormats}
                    showStatusBar={showStatusBar}
                    formatFilter={effectiveFormatFilter}
                    statusFilter={statusFilter}
                    formatCounts={formatCounts}
                    statusCounts={statusCounts}
                    config={config}
                    isVi={isVi}
                    onFormatChange={handleFormatFilterChange}
                    onStatusChange={handleStatusFilterChange}
                />
            )}

            {sectionsOut.length > 0 ? sectionsOut : (
                <div className='jf-hl-empty'>
                    {isVi ? 'Không có mục nào phù hợp' : 'No matching items found'}
                </div>
            )}
        </div>
    );
};

export default YouTubeHome;
