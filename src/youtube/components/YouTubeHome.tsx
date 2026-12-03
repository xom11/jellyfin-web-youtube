import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { MediaType } from '@jellyfin/sdk/lib/generated-client/models/media-type';
import { SortOrder } from '@jellyfin/sdk/lib/generated-client/models/sort-order';
import { getImageApi } from '@jellyfin/sdk/lib/utils/api/image-api';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import { useQueries, useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import React, { type FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import itemContextMenu from 'components/itemContextMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import { EventType } from 'constants/eventType';
import { useUserViews } from 'hooks/api/useUserViews';
import { useApi } from 'hooks/useApi';
import globalize from 'lib/globalize';
import Events from 'utils/events';
import { queryClient } from 'utils/query/queryClient';

import { useStatusFeed } from '../hooks/useStatusFeed';
import { useYouTubeConfig } from '../hooks/useYouTubeConfig';
import { type StatusFeedEntry, formatStatusTooltip, getItemStatusInfo } from '../statusFeed';
import {
    type ResolvedLibraryAppearance,
    isLibraryHidden,
    matchStatusKey,
    resolveLibraryAppearance
} from '../utils/configMatcher';
import { formatDurationTicks, formatRelativeDate, getWatchProgress } from '../utils/formatting';
import { isJellyfinItem4K, normalizeId } from '../utils/platform';
import { buildLeafTopicEntries, type LeafTopicEntry } from '../utils/topicFolders';

import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';
import './YouTubeHome.scss';

const SESSION_CHIP_KEY = 'jfYtHomeActiveChip';
const SESSION_SUBTOPIC_KEY = 'jfYtHomeActiveSubTopic';
const SESSION_STATUS_KEY = 'jfYtHomeStatusFilter';

const CHIP_TOPICS = 'topics';
const CHIP_RECENT = 'recent';
const FLAT_GRID_LIMIT = 8;
const STRIP_DISPLAY_LIMIT = 12;
const PAGE_STEP = 60;
const SKELETON_IDS = ['sk-1', 'sk-2', 'sk-3', 'sk-4', 'sk-5', 'sk-6', 'sk-7', 'sk-8'];

const FEED_ITEM_FIELDS: ItemFields[] = [
    ItemFields.Path,
    ItemFields.DateCreated,
    ItemFields.Width,
    ItemFields.Height,
    ItemFields.PrimaryImageAspectRatio,
    ItemFields.MediaSourceCount,
    ItemFields.ParentId
];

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

type VideoStatusState = 'published' | 'unpublished' | null;

interface EnrichedVideoEntry {
    item: BaseItemDto;
    lib: BaseItemDto;
    appearance: ResolvedLibraryAppearance;
    topicTitle?: string;
    statusInfo: StatusFeedEntry | null;
    statusState: VideoStatusState;
}

function readSessionValue(key: string, fallback: string): string {
    try {
        return window.sessionStorage.getItem(key) || fallback;
    } catch {
        return fallback;
    }
}

function writeSessionValue(key: string, value: string): void {
    try {
        window.sessionStorage.setItem(key, value);
    } catch {
        // Ignore restricted storage
    }
}

function readInitialChip(): string {
    const raw = readSessionValue(SESSION_CHIP_KEY, CHIP_TOPICS);
    if (raw === 'all') {
        return CHIP_TOPICS;
    }
    return raw || CHIP_TOPICS;
}

function readInitialStatusFilter(): StatusFilterValue {
    const raw = readSessionValue(SESSION_STATUS_KEY, 'all');
    if (raw === 'published' || raw === 'unpublished' || raw === 'all') {
        return raw;
    }
    return 'all';
}

function isVietnameseLocale(): boolean {
    try {
        const loc = globalize.getCurrentLocale?.() || document.documentElement.lang || '';
        return loc.toLowerCase().startsWith('vi');
    } catch {
        return false;
    }
}

function getCategoryStyle(appearance: ResolvedLibraryAppearance): React.CSSProperties {
    return {
        ['--yt-cat-color' as string]: appearance.color,
        ['--yt-cat-rgb' as string]: appearance.rgb,
        ['--yt-cat-strong' as string]: appearance.strongColor
    };
}

function getDateSortValue(item: BaseItemDto): number {
    const raw = item.DateCreated || item.PremiereDate || '';
    if (!raw) {
        return 0;
    }
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function getCardThumbnailUrl(
    api: ReturnType<typeof useApi>['api'],
    item: BaseItemDto
): string | undefined {
    if (!api || !item.Id) {
        return undefined;
    }

    const imageApi = getImageApi(api);

    if (item.ImageTags?.Primary) {
        return imageApi.getItemImageUrl(item, ImageType.Primary, {
            fillWidth: 640,
            quality: 90
        });
    }

    if (item.ImageTags?.Thumb) {
        return imageApi.getItemImageUrl(item, ImageType.Thumb, {
            fillWidth: 640,
            quality: 90
        });
    }

    if (item.BackdropImageTags && item.BackdropImageTags.length > 0) {
        return imageApi.getItemImageUrlById(item.Id, ImageType.Backdrop, {
            fillWidth: 640,
            quality: 90,
            tag: item.BackdropImageTags[0]
        });
    }

    if (item.ParentThumbItemId && item.ParentThumbImageTag) {
        return imageApi.getItemImageUrlById(item.ParentThumbItemId, ImageType.Thumb, {
            fillWidth: 640,
            quality: 90,
            tag: item.ParentThumbImageTag
        });
    }

    if (item.ParentBackdropItemId && item.ParentBackdropImageTags && item.ParentBackdropImageTags.length > 0) {
        return imageApi.getItemImageUrlById(item.ParentBackdropItemId, ImageType.Backdrop, {
            fillWidth: 640,
            quality: 90,
            tag: item.ParentBackdropImageTags[0]
        });
    }

    return undefined;
}

function hasNonAsciiChar(value: string): boolean {
    for (let i = 0; i < value.length; i++) {
        if (value.charCodeAt(i) > 127) {
            return true;
        }
    }
    return false;
}

function renderCategoryIcon(iconName: string, collectionType?: string | null): React.JSX.Element {
    const key = (iconName || '').trim().toLowerCase();

    if (iconName && hasNonAsciiChar(iconName)) {
        return <span aria-hidden='true'>{iconName}</span>;
    }

    if (collectionType === CollectionType.Playlists || key.indexOf('playlist') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M15 6H3v2h12V6zm0 4H3v2h12v-2zM3 16h8v-2H3v2zM17 6v8.18c-.31-.11-.65-.18-1-.18-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3V8h3V6h-5z' />
            </svg>
        );
    }

    if (key.indexOf('film') !== -1 || key.indexOf('movie') !== -1 || collectionType === CollectionType.Movies) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z' />
            </svg>
        );
    }

    if (key.indexOf('tv') !== -1 || key.indexOf('show') !== -1 || collectionType === CollectionType.Tvshows) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M21 3H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5v2h8v-2h5a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 14H3V5h18v12z' />
            </svg>
        );
    }

    if (key.indexOf('music') !== -1 || key.indexOf('audio') !== -1 || collectionType === CollectionType.Music || collectionType === CollectionType.Musicvideos) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' />
            </svg>
        );
    }

    if (key.indexOf('code') !== -1 || key.indexOf('terminal') !== -1 || key.indexOf('dev') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z' />
            </svg>
        );
    }

    if (key.indexOf('book') !== -1 || key.indexOf('school') !== -1 || key.indexOf('study') !== -1 || key.indexOf('learn') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M12 3L1 9l4 2.18v6L12 21l7-3.82v-6l2-1.09V17h2V9L12 3zm6.82 6L12 12.72 5.18 9 12 5.28 18.82 9z' />
            </svg>
        );
    }

    if (key.indexOf('camera') !== -1 || key.indexOf('photo') !== -1 || key.indexOf('vlog') !== -1 || key.indexOf('video') !== -1 || key.indexOf('play') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M17 10.5V7a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3.5l4 4v-11l-4 4z' />
            </svg>
        );
    }

    if (key.indexOf('game') !== -1 || key.indexOf('sport') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M21 6H3a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2zm-10 7H8v3H6v-3H3v-2h3V8h2v3h3v2zm4.5 2a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm4-3a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z' />
            </svg>
        );
    }

    return (
        <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
            <path d='M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z' />
        </svg>
    );
}

function getStatusForPath(
    rawPath: string | null | undefined,
    isStatusFeedActive: boolean,
    config: ReturnType<typeof useYouTubeConfig>,
    statusFeed: ReturnType<typeof useStatusFeed>
): { statusInfo: StatusFeedEntry | null; statusState: 'published' | 'unpublished' | null } {
    if (!isStatusFeedActive) {
        return { statusInfo: null, statusState: null };
    }
    const key = matchStatusKey(rawPath, config.statusFeed?.keyRules);
    if (!key) {
        return { statusInfo: null, statusState: null };
    }
    const info = getItemStatusInfo(rawPath, config, statusFeed);
    return {
        statusInfo: info,
        statusState: info ? 'published' : 'unpublished'
    };
}

function computeTopicStatusStats(
    topic: LeafTopicEntry,
    isStatusFeedActive: boolean,
    config: ReturnType<typeof useYouTubeConfig>,
    statusFeed: ReturnType<typeof useStatusFeed>
): { total: number; pub: number; unpub: number } {
    const total = topic.videoPaths.length || topic.count || 0;
    if (!isStatusFeedActive) {
        return { total, pub: 0, unpub: 0 };
    }
    let tracked = 0;
    let pub = 0;
    for (const path of topic.videoPaths) {
        const key = matchStatusKey(path, config.statusFeed?.keyRules);
        if (!key) {
            continue;
        }
        tracked++;
        if (getItemStatusInfo(path, config, statusFeed)) {
            pub++;
        }
    }
    return {
        total,
        pub,
        unpub: Math.max(0, tracked - pub)
    };
}

interface VideoCardProps {
    entry: EnrichedVideoEntry;
    api: ReturnType<typeof useApi>['api'];
    defaultServerId: string;
    publishedLabel?: string;
    onPlay: (event: React.MouseEvent<HTMLAnchorElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
    onSelectLibrary: (event: React.MouseEvent<HTMLButtonElement>) => void;
    compactMeta?: boolean;
}

const VideoCard: FC<VideoCardProps> = ({
    entry,
    api,
    defaultServerId,
    publishedLabel,
    onPlay,
    onContextMenu,
    onSelectLibrary,
    compactMeta = false
}) => {
    const { item, appearance, topicTitle, statusInfo } = entry;
    const itemId = item.Id || '';
    const serverId = item.ServerId || defaultServerId;
    const detailsUrl = appRouter.getRouteUrl(item, { serverId });
    const thumbUrl = getCardThumbnailUrl(api, item);
    const durationLabel = formatDurationTicks(item.RunTimeTicks);
    const progress = getWatchProgress(item);
    const is4K = isJellyfinItem4K(item);
    const relativeDate = formatRelativeDate(item.DateCreated || item.PremiereDate);
    const channelOrTopic = statusInfo?.channel
        || (topicTitle ? `${appearance.label} \u00b7 ${topicTitle}` : '')
        || (item.SeriesName ? `${item.SeriesName} \u00b7 ${appearance.label}` : appearance.label);
    const subtitle = relativeDate ? `${channelOrTopic} \u00b7 ${relativeDate}` : channelOrTopic;
    const statusTooltip = statusInfo ? formatStatusTooltip(statusInfo, publishedLabel) : '';

    return (
        <article className={classNames('yt-card', { 'yt-card--strip': compactMeta })}>
            <a
                href={detailsUrl}
                data-item-id={itemId}
                onClick={onPlay}
                className='yt-card-thumb-link'
                aria-label={item.Name || 'Play video'}
            >
                {thumbUrl ? (
                    <img
                        src={thumbUrl}
                        alt={item.Name || ''}
                        loading='lazy'
                        decoding='async'
                        className='yt-card-thumb-img'
                    />
                ) : (
                    <div className='yt-card-thumb-placeholder'>
                        {renderCategoryIcon(appearance.icon, entry.lib.CollectionType)}
                    </div>
                )}

                {(is4K || statusInfo) && (
                    <div className='yt-card-top-badges'>
                        {is4K && (
                            <span className='yt-badge-4k'>4K</span>
                        )}
                        {statusInfo && (
                            <span
                                className='yt-badge-status'
                                title={statusTooltip}
                                aria-label={statusTooltip}
                            >
                                <svg viewBox='0 0 24 24' width='13' height='13' fill='currentColor' aria-hidden='true'>
                                    <path d='M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z' />
                                </svg>
                            </span>
                        )}
                    </div>
                )}

                {durationLabel && (
                    <span className='yt-card-duration'>{durationLabel}</span>
                )}

                {progress.pct > 0 && (
                    <div className='yt-card-progress'>
                        <div
                            className='yt-card-progress-fill'
                            style={{ width: `${progress.pct}%` }}
                        />
                    </div>
                )}
            </a>

            <div className='yt-card-meta'>
                <button
                    type='button'
                    data-chip-id={appearance.id}
                    onClick={onSelectLibrary}
                    style={getCategoryStyle(appearance)}
                    className='yt-card-avatar'
                    title={appearance.label}
                    aria-label={appearance.label}
                >
                    {renderCategoryIcon(appearance.icon, entry.lib.CollectionType)}
                </button>

                <div className='yt-card-text'>
                    <a
                        href={detailsUrl}
                        data-item-id={itemId}
                        onClick={onPlay}
                        className='yt-card-title'
                        title={item.Name || undefined}
                    >
                        {item.Name || 'Untitled'}
                    </a>
                    <div className='yt-card-subtitle' title={subtitle}>
                        {subtitle}
                    </div>
                </div>

                <button
                    type='button'
                    data-item-id={itemId}
                    onClick={onContextMenu}
                    className='yt-card-menu-btn'
                    aria-label='More options'
                    title='More options'
                >
                    <svg viewBox='0 0 24 24' width='18' height='18' fill='currentColor' aria-hidden='true'>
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

function indexSectionVideosByTopic(topics: LeafTopicEntry[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const topic of topics) {
        for (const tv of topic.videos) {
            if (tv.Id) {
                map.set(tv.Id, topic.title);
            }
        }
    }
    return map;
}

function addItemsToMap(map: Map<string, BaseItemDto>, items: BaseItemDto[]): void {
    for (const item of items) {
        if (item.Id) {
            map.set(item.Id, item);
        }
    }
}

interface SectionRenderItem {
    entry: VisibleLibraryEntry;
    data?: LibrarySectionData;
}

function buildRecentMergedEntries(
    sections: SectionRenderItem[],
    enrichFn: (item: BaseItemDto, libEntry: VisibleLibraryEntry, topicTitle?: string) => EnrichedVideoEntry
): EnrichedVideoEntry[] {
    const merged: EnrichedVideoEntry[] = [];
    const seen = new Set<string>();

    for (const sec of sections) {
        if (sec.entry.isPlaylists || !sec.data) {
            continue;
        }
        const topicByVideoId = indexSectionVideosByTopic(sec.data.topics);
        for (const video of sec.data.allVideos) {
            const nid = normalizeId(video.Id);
            if (!nid || seen.has(nid)) {
                continue;
            }
            seen.add(nid);
            merged.push(
                enrichFn(video, sec.entry, video.Id ? topicByVideoId.get(video.Id) : undefined)
            );
        }
    }

    merged.sort((a, b) => getDateSortValue(b.item) - getDateSortValue(a.item));
    return merged;
}

function collectKnownItems(
    resumeEntries: EnrichedVideoEntry[],
    sections: SectionRenderItem[]
): Map<string, BaseItemDto> {
    const map = new Map<string, BaseItemDto>();
    for (const entry of resumeEntries) {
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

export const YouTubeHome: FC = () => {
    const { api, user, __legacyApiClient__ } = useApi();
    const config = useYouTubeConfig();
    const statusFeed = useStatusFeed(config);
    const { data: userViewsData, isPending: isViewsPending } = useUserViews({ userId: user?.Id });
    const rootRef = useRef<HTMLDivElement | null>(null);

    const [ activeChip, setActiveChip ] = useState<string>(() => readInitialChip());
    const [ activeSubTopic, setActiveSubTopic ] = useState<string>(() => readSessionValue(SESSION_SUBTOPIC_KEY, 'all'));
    const [ statusFilter, setStatusFilter ] = useState<StatusFilterValue>(() => readInitialStatusFilter());
    const [ gridLimit, setGridLimit ] = useState<number>(PAGE_STEP);

    const isVi = isVietnameseLocale();
    const tTopicsChip = isVi ? 'Tất cả chủ đề' : 'All Topics';
    const tRecentChip = isVi ? 'Mới thêm' : 'Recently Added';
    const tContinueWatching = globalize.translate('HeaderContinueWatching') || (isVi ? 'Tiếp tục xem' : 'Continue Watching');
    const tPlaylistsTitle = globalize.translate('Playlists') || 'Playlists';
    const tOpenFolder = isVi ? 'Mở thư mục' : 'Open folder';
    const tViewAll = isVi ? 'Xem tất cả' : 'View all';
    const tShowMore = globalize.translate('ShowMore') || 'Show more';
    const tAllSubtopics = isVi ? 'Tất cả' : 'All';

    // Keep sticky chip bar aligned directly below the upstream fixed AppBar without modifying AppLayout.
    useEffect(() => {
        const rootEl = rootRef.current;
        if (!rootEl) {
            return undefined;
        }

        const header = document.querySelector<HTMLElement>('.skinHeader:not(.osdHeader), .MuiAppBar-root');
        const syncHeaderHeight = () => {
            const height = header ? Math.round(header.getBoundingClientRect().height) : 64;
            if (height > 0) {
                rootEl.style.setProperty('--yt-header-height', `${height}px`);
            }
        };

        syncHeaderHeight();
        window.addEventListener('resize', syncHeaderHeight);
        return () => window.removeEventListener('resize', syncHeaderHeight);
    }, []);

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

    const visibleLibraries = useMemo<VisibleLibraryEntry[]>(() => {
        const items = userViewsData?.Items || [];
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
    }, [ userViewsData, config ]);

    const hiddenSet = useMemo(() => {
        const set = new Set<string>();
        for (const id of config.hiddenLibraryIds || []) {
            const norm = normalizeId(id);
            if (norm) {
                set.add(norm);
            }
        }
        return set;
    }, [ config.hiddenLibraryIds ]);

    const sectionQueries = useQueries({
        queries: visibleLibraries.map(entry => ({
            queryKey: ['YouTubeHome', 'Section', user?.Id, entry.lib.Id, entry.isPlaylists],
            queryFn: async ({ signal }: { signal: AbortSignal }) => {
                if (!api || !user?.Id || !entry.lib.Id) {
                    return {
                        mode: 'grid' as const,
                        playlists: [],
                        topics: [],
                        rootVideos: [],
                        allVideos: [],
                        totalCount: 0
                    };
                }
                return fetchSingleLibrarySection(api, user.Id, entry, signal);
            },
            enabled: Boolean(api && user?.Id && entry.lib.Id),
            staleTime: 60000,
            refetchOnWindowFocus: false
        }))
    });

    const resumeQuery = useQuery({
        queryKey: ['YouTubeHome', 'Resume', user?.Id],
        queryFn: async ({ signal }) => {
            if (!api || !user?.Id) {
                return [] as BaseItemDto[];
            }
            const res = await getLibraryApi(api).getResumeItems({
                userId: user.Id,
                limit: 12,
                mediaTypes: [MediaType.Video],
                fields: FEED_ITEM_FIELDS,
                enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
                imageTypeLimit: 1,
                enableUserData: true
            }, { signal });
            return res.data.Items || [];
        },
        enabled: Boolean(api && user?.Id),
        staleTime: 60000,
        refetchOnWindowFocus: false
    });

    const librarySections = useMemo(() => {
        return visibleLibraries.map((entry, idx) => ({
            entry,
            query: sectionQueries[idx],
            data: sectionQueries[idx]?.data
        }));
    }, [ visibleLibraries, sectionQueries ]);

    const playlistSection = useMemo(
        () => librarySections.find(sec => sec.entry.isPlaylists),
        [ librarySections ]
    );
    const hasPlaylists = (playlistSection?.data?.playlists.length || 0) > 0;

    const chipLibraries = useMemo(() => {
        return visibleLibraries.filter(entry => !entry.isPlaylists || hasPlaylists);
    }, [ visibleLibraries, hasPlaylists ]);

    const selectedSection = useMemo(() => {
        if (activeChip === CHIP_TOPICS || activeChip === CHIP_RECENT) {
            return undefined;
        }
        return librarySections.find(sec => sec.entry.appearance.id === activeChip);
    }, [ activeChip, librarySections ]);

    useEffect(() => {
        if (!isViewsPending && activeChip !== CHIP_TOPICS && activeChip !== CHIP_RECENT && visibleLibraries.length > 0 && !selectedSection) {
            setActiveChip(CHIP_TOPICS);
            writeSessionValue(SESSION_CHIP_KEY, CHIP_TOPICS);
        }
    }, [ activeChip, isViewsPending, selectedSection, visibleLibraries.length ]);

    const defaultServerId = __legacyApiClient__?.serverId() || '';
    const statusFeedUrl = (config.statusFeed?.url || '').trim();
    const isStatusFeedActive = Boolean(statusFeedUrl) && statusFeed.loaded;

    const buildEnrichedEntry = useCallback((
        item: BaseItemDto,
        libEntry: VisibleLibraryEntry,
        topicTitle?: string
    ): EnrichedVideoEntry => {
        const st = getStatusForPath(item.Path, isStatusFeedActive, config, statusFeed);
        return {
            item,
            lib: libEntry.lib,
            appearance: libEntry.appearance,
            topicTitle,
            statusInfo: st.statusInfo,
            statusState: st.statusState
        };
    }, [ config, isStatusFeedActive, statusFeed ]);

    const libByIdMap = useMemo(() => {
        const map = new Map<string, VisibleLibraryEntry>();
        for (const entry of visibleLibraries) {
            if (entry.lib.Id) {
                map.set(normalizeId(entry.lib.Id), entry);
            }
        }
        return map;
    }, [ visibleLibraries ]);

    const fallbackLibEntry = useMemo<VisibleLibraryEntry | undefined>(
        () => visibleLibraries.find(entry => !entry.isPlaylists) || visibleLibraries[0],
        [ visibleLibraries ]
    );

    const resumeEntries = useMemo<EnrichedVideoEntry[]>(() => {
        const raw = resumeQuery.data || [];
        const result: EnrichedVideoEntry[] = [];
        for (const item of raw) {
            const parentNorm = normalizeId(item.ParentId);
            if (parentNorm && hiddenSet.has(parentNorm)) {
                continue;
            }
            const matchedLib = (parentNorm && libByIdMap.get(parentNorm)) || fallbackLibEntry;
            if (!matchedLib) {
                continue;
            }
            result.push(buildEnrichedEntry(item, matchedLib));
        }
        return result;
    }, [ buildEnrichedEntry, fallbackLibEntry, hiddenSet, libByIdMap, resumeQuery.data ]);

    const recentMergedEntries = useMemo<EnrichedVideoEntry[]>(
        () => buildRecentMergedEntries(librarySections, buildEnrichedEntry),
        [ buildEnrichedEntry, librarySections ]
    );

    const statusCounts = useMemo(() => {
        const sourceVideos = selectedSection && !selectedSection.entry.isPlaylists && selectedSection.data ?
            selectedSection.data.allVideos.map(v => buildEnrichedEntry(v, selectedSection.entry)) :
            recentMergedEntries;

        let published = 0;
        let unpublished = 0;
        for (const entry of sourceVideos) {
            if (entry.statusState === 'published') {
                published++;
            } else if (entry.statusState === 'unpublished') {
                unpublished++;
            }
        }

        return {
            all: sourceVideos.length,
            published,
            unpublished
        };
    }, [ buildEnrichedEntry, recentMergedEntries, selectedSection ]);

    const allKnownItemsById = useMemo(
        () => collectKnownItems(resumeEntries, librarySections),
        [ librarySections, resumeEntries ]
    );

    const handleChipClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const nextChip = event.currentTarget.dataset.chipId || CHIP_TOPICS;
        setActiveChip(nextChip);
        setActiveSubTopic('all');
        setGridLimit(PAGE_STEP);
        writeSessionValue(SESSION_CHIP_KEY, nextChip);
        writeSessionValue(SESSION_SUBTOPIC_KEY, 'all');
    }, []);

    const handleSubTopicClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const nextSub = event.currentTarget.dataset.subtopicId || 'all';
        setActiveSubTopic(nextSub);
        setGridLimit(PAGE_STEP);
        writeSessionValue(SESSION_SUBTOPIC_KEY, nextSub);
    }, []);

    const handleStatusFilterChange = useCallback((nextFilter: StatusFilterValue) => {
        setStatusFilter(nextFilter);
        writeSessionValue(SESSION_STATUS_KEY, nextFilter);
    }, []);

    const handleShowMore = useCallback(() => {
        setGridLimit(prev => prev + PAGE_STEP);
    }, []);

    const handleCardPlayClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const itemId = event.currentTarget.dataset.itemId;
        if (!itemId) {
            return;
        }
        const item = allKnownItemsById.get(itemId);
        if (!item) {
            return;
        }
        event.preventDefault();
        const progress = getWatchProgress(item);
        void playbackManager.play({
            items: [item],
            fullscreen: true,
            startPositionTicks: progress.positionTicks
        });
    }, [ allKnownItemsById ]);

    const handleCardMenuClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();

        const itemId = event.currentTarget.dataset.itemId;
        if (!itemId) {
            return;
        }
        const item = allKnownItemsById.get(itemId);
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
    }, [ allKnownItemsById, user ]);

    const matchesStatus = useCallback((state: 'published' | 'unpublished' | null) => {
        if (!isStatusFeedActive || statusFilter === 'all') {
            return true;
        }
        return state === statusFilter;
    }, [ isStatusFeedActive, statusFilter ]);

    const isInitialLoading = isViewsPending
        || (visibleLibraries.length > 0 && sectionQueries.every(q => q.isPending && !q.data));

    const showStatusBar = isStatusFeedActive
        && (statusCounts.published + statusCounts.unpublished > 0 || statusFilter !== 'all');

    const renderSectionHeader = (
        label: string,
        appearance: ResolvedLibraryAppearance,
        collectionType: string | null | undefined,
        href: string,
        countText: string
    ) => (
        <div className='yt-section-head'>
            <a href={href} className='yt-section-title-link'>
                <span className='yt-section-badge' style={getCategoryStyle(appearance)}>
                    {renderCategoryIcon(appearance.icon, collectionType)}
                </span>
                <h2 className='yt-section-title'>{label}</h2>
                {countText && <span className='yt-section-count'>{countText}</span>}
                <span className='yt-section-chevron' aria-hidden='true'>&rarr;</span>
            </a>
        </div>
    );

    const renderPlaylistCards = (playlists: BaseItemDto[], libEntry: VisibleLibraryEntry) => (
        <div className='yt-playlist-grid'>
            {playlists.map(playlist => {
                const plId = playlist.Id || '';
                const serverId = playlist.ServerId || defaultServerId;
                const url = appRouter.getRouteUrl(playlist, { serverId });
                const thumbUrl = getCardThumbnailUrl(api, playlist);
                const count = playlist.RecursiveItemCount ?? playlist.ChildCount ?? 0;

                return (
                    <article key={plId} className='yt-playlist-card'>
                        <a href={url} className='yt-playlist-thumb-link'>
                            {thumbUrl ? (
                                <img
                                    src={thumbUrl}
                                    alt={playlist.Name || ''}
                                    loading='lazy'
                                    decoding='async'
                                    className='yt-card-thumb-img'
                                />
                            ) : (
                                <div className='yt-card-thumb-placeholder'>
                                    {renderCategoryIcon('playlist', CollectionType.Playlists)}
                                </div>
                            )}
                            <div className='yt-playlist-overlay-pill'>
                                {renderCategoryIcon('playlist', CollectionType.Playlists)}
                                <span>{count > 0 ? `${count} video` : tPlaylistsTitle}</span>
                            </div>
                        </a>

                        <div className='yt-playlist-meta'>
                            <a href={url} className='yt-card-title' title={playlist.Name || undefined}>
                                {playlist.Name || 'Playlist'}
                            </a>
                            <button
                                type='button'
                                data-item-id={plId}
                                onClick={handleCardMenuClick}
                                className='yt-card-menu-btn'
                                aria-label='More options'
                                title='More options'
                            >
                                <svg viewBox='0 0 24 24' width='18' height='18' fill='currentColor' aria-hidden='true'>
                                    <path d='M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z' />
                                </svg>
                            </button>
                        </div>
                        <div className='yt-playlist-lib-hint'>{libEntry.appearance.label}</div>
                    </article>
                );
            })}
        </div>
    );

    const renderTopicCardsGrid = (
        topics: LeafTopicEntry[],
        libEntry: VisibleLibraryEntry
    ) => {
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
            <div className='yt-topics-grid' style={getCategoryStyle(libEntry.appearance)}>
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
                        <a key={topic.id} href={topicUrl} className='yt-topic-card'>
                            <div className='yt-topic-card-meta'>
                                <span className='yt-topic-eyebrow'>{topic.eyebrow}</span>
                                <span className='yt-topic-title'>{topic.title}</span>
                                <div className='yt-topic-sub-row'>
                                    <span className='yt-topic-count'>{countLabel}</span>
                                    {isStatusFeedActive && stats.pub > 0 && statusFilter === 'all' && (
                                        <span className='yt-topic-yt-pill'>{stats.pub} YT</span>
                                    )}
                                </div>
                            </div>
                            <span className='yt-topic-icon'>
                                {renderCategoryIcon(libEntry.appearance.icon, libEntry.lib.CollectionType)}
                            </span>
                        </a>
                    );
                })}
            </div>
        );
    };

    const renderLibraryOverviewSection = (sec: SectionRenderItem): React.JSX.Element | null => {
        if (sec.entry.isPlaylists || !sec.data) {
            return null;
        }

        const { entry, data } = sec;
        const libRoute = `#${appRouter.getRouteUrl(entry.lib, { context: entry.lib.CollectionType }).replace(/^#/, '')}`;

        if (data.mode === 'folders') {
            const topicGrid = renderTopicCardsGrid(data.topics, entry);
            const rootVideos = data.rootVideos
                .map(v => buildEnrichedEntry(v, entry))
                .filter(ev => matchesStatus(ev.statusState));

            if (!topicGrid && rootVideos.length === 0) {
                return null;
            }

            return (
                <section key={`section-${entry.appearance.id}`} className='yt-section'>
                    {renderSectionHeader(
                        entry.appearance.label,
                        entry.appearance,
                        entry.lib.CollectionType,
                        libRoute,
                        data.totalCount > 0 ? `${data.totalCount} video` : ''
                    )}
                    {topicGrid}
                    {rootVideos.length > 0 && (
                        <div className='yt-video-grid yt-video-grid--sub'>
                            {rootVideos.map(ev => (
                                <VideoCard
                                    key={ev.item.Id || ''}
                                    entry={ev}
                                    api={api}
                                    defaultServerId={defaultServerId}
                                    publishedLabel={config.statusFeed?.publishedLabel}
                                    onPlay={handleCardPlayClick}
                                    onContextMenu={handleCardMenuClick}
                                    onSelectLibrary={handleChipClick}
                                />
                            ))}
                        </div>
                    )}
                </section>
            );
        }

        const filteredVideos = data.allVideos
            .map(v => buildEnrichedEntry(v, entry))
            .filter(ev => matchesStatus(ev.statusState));

        if (filteredVideos.length === 0) {
            return null;
        }

        const isStrip = data.mode === 'strip';
        const shown = isStrip ? filteredVideos.slice(0, STRIP_DISPLAY_LIMIT) : filteredVideos;
        const countText = statusFilter === 'all' ? `${data.totalCount} video` : `${filteredVideos.length} video`;

        return (
            <section key={`section-${entry.appearance.id}`} className='yt-section'>
                {renderSectionHeader(
                    entry.appearance.label,
                    entry.appearance,
                    entry.lib.CollectionType,
                    libRoute,
                    countText
                )}
                <div className={isStrip ? 'yt-video-strip' : 'yt-video-grid'}>
                    {shown.map(ev => (
                        <VideoCard
                            key={ev.item.Id || ''}
                            entry={ev}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={config.statusFeed?.publishedLabel}
                            onPlay={handleCardPlayClick}
                            onContextMenu={handleCardMenuClick}
                            onSelectLibrary={handleChipClick}
                            compactMeta={isStrip}
                        />
                    ))}
                    {isStrip && filteredVideos.length > STRIP_DISPLAY_LIMIT && (
                        <a href={libRoute} className='yt-more-strip-card'>
                            <span>{tViewAll} ({filteredVideos.length})</span>
                            <span aria-hidden='true'>&rarr;</span>
                        </a>
                    )}
                </div>
            </section>
        );
    };

    const renderTopicsOverview = () => {
        const sectionsOut: React.JSX.Element[] = [];

        if (resumeEntries.length > 0 && statusFilter === 'all') {
            sectionsOut.push(
                <section key='resume-section' className='yt-section'>
                    <div className='yt-section-head'>
                        <div className='yt-section-title-static'>
                            <span className='yt-section-badge yt-section-badge--resume'>
                                <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                                    <path d='M8 5v14l11-7z' />
                                </svg>
                            </span>
                            <h2 className='yt-section-title'>{tContinueWatching}</h2>
                        </div>
                    </div>
                    <div className='yt-video-strip'>
                        {resumeEntries.map(entry => (
                            <VideoCard
                                key={`resume-${entry.item.Id}`}
                                entry={entry}
                                api={api}
                                defaultServerId={defaultServerId}
                                publishedLabel={config.statusFeed?.publishedLabel}
                                onPlay={handleCardPlayClick}
                                onContextMenu={handleCardMenuClick}
                                onSelectLibrary={handleChipClick}
                                compactMeta
                            />
                        ))}
                    </div>
                </section>
            );
        }

        if (playlistSection?.data && playlistSection.data.playlists.length > 0 && statusFilter === 'all') {
            const plLib = playlistSection.entry;
            const playlists = playlistSection.data.playlists;
            const plUrl = `#/list?parentId=${plLib.lib.Id}&serverId=${plLib.lib.ServerId || defaultServerId}`;

            sectionsOut.push(
                <section key={`section-${plLib.appearance.id}`} className='yt-section'>
                    {renderSectionHeader(
                        tPlaylistsTitle,
                        plLib.appearance,
                        CollectionType.Playlists,
                        plUrl,
                        `${playlists.length}`
                    )}
                    {renderPlaylistCards(playlists, plLib)}
                </section>
            );
        }

        for (const sec of librarySections) {
            const el = renderLibraryOverviewSection(sec);
            if (el) {
                sectionsOut.push(el);
            }
        }

        if (sectionsOut.length === 0) {
            return (
                <div className='yt-feed-empty'>
                    <div className='yt-feed-empty-title'>
                        {isVi ? 'Không có mục nào phù hợp' : 'No matching items found'}
                    </div>
                </div>
            );
        }

        return <div className='yt-sections-stack'>{sectionsOut}</div>;
    };

    const renderSingleLibraryView = () => {
        if (!selectedSection) {
            return null;
        }
        const { entry, data } = selectedSection;
        const libRoute = `#${appRouter.getRouteUrl(entry.lib, { context: entry.lib.CollectionType }).replace(/^#/, '')}`;

        if (!data) {
            return (
                <div className='yt-video-grid'>
                    {SKELETON_IDS.map(skId => (
                        <div key={skId} className='yt-skeleton-card' aria-hidden='true'>
                            <div className='yt-skeleton-thumb' />
                        </div>
                    ))}
                </div>
            );
        }

        if (entry.isPlaylists) {
            const plUrl = `#/list?parentId=${entry.lib.Id}&serverId=${entry.lib.ServerId || defaultServerId}`;
            return (
                <section className='yt-section'>
                    {renderSectionHeader(tPlaylistsTitle, entry.appearance, CollectionType.Playlists, plUrl, `${data.playlists.length}`)}
                    {data.playlists.length > 0 ?
                        renderPlaylistCards(data.playlists, entry) :
                        (
                            <div className='yt-feed-empty'>
                                <div className='yt-feed-empty-title'>
                                    {isVi ? 'Chưa có playlist nào' : 'No playlists yet'}
                                </div>
                            </div>
                        )}
                </section>
            );
        }

        const activeTopicObj = activeSubTopic !== 'all' ?
            data.topics.find(t => t.id === activeSubTopic) :
            undefined;

        const baseVideos = activeTopicObj ? activeTopicObj.videos : data.allVideos;
        const filteredVideos = baseVideos
            .map(v => buildEnrichedEntry(v, entry, activeTopicObj?.title))
            .filter(ev => matchesStatus(ev.statusState));
        const pagedVideos = filteredVideos.slice(0, gridLimit);

        const activeTopicUrl = activeTopicObj ?
            `#/list?parentId=${activeTopicObj.id}&serverId=${activeTopicObj.folder.ServerId || defaultServerId}` :
            libRoute;

        return (
            <div className='yt-sections-stack'>
                {data.topics.length > 0 && (
                    <div className='yt-subtopic-shelf' style={getCategoryStyle(entry.appearance)}>
                        <div className='yt-subtopic-shelf-head'>
                            <span className='yt-subtopic-shelf-title'>{entry.appearance.label}</span>
                            <a href={activeTopicUrl} className='yt-subtopic-open-link'>
                                <span>{tOpenFolder}</span>
                                <span aria-hidden='true'>&rarr;</span>
                            </a>
                        </div>
                        <div className='yt-subtopic-pills'>
                            <button
                                type='button'
                                data-subtopic-id='all'
                                onClick={handleSubTopicClick}
                                className={classNames('yt-subtopic-pill', { 'is-active': !activeTopicObj })}
                            >
                                {tAllSubtopics} ({data.allVideos.length})
                            </button>
                            {data.topics.map(topic => {
                                const label = topic.eyebrow !== entry.appearance.label.toUpperCase() ?
                                    `${topic.eyebrow} \u00b7 ${topic.title}` :
                                    topic.title;
                                const isActive = activeTopicObj?.id === topic.id;
                                return (
                                    <button
                                        key={topic.id}
                                        type='button'
                                        data-subtopic-id={topic.id}
                                        onClick={handleSubTopicClick}
                                        className={classNames('yt-subtopic-pill', { 'is-active': isActive })}
                                    >
                                        <span>{label}</span>
                                        <span className='yt-subtopic-pill-count'>{topic.count}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {!activeTopicObj && data.topics.length > 0 && renderTopicCardsGrid(data.topics, entry)}

                {pagedVideos.length > 0 ? (
                    <>
                        <div className='yt-video-grid'>
                            {pagedVideos.map(ev => (
                                <VideoCard
                                    key={ev.item.Id || ''}
                                    entry={ev}
                                    api={api}
                                    defaultServerId={defaultServerId}
                                    publishedLabel={config.statusFeed?.publishedLabel}
                                    onPlay={handleCardPlayClick}
                                    onContextMenu={handleCardMenuClick}
                                    onSelectLibrary={handleChipClick}
                                />
                            ))}
                        </div>
                        {filteredVideos.length > pagedVideos.length && (
                            <div className='yt-show-more-wrap'>
                                <button type='button' onClick={handleShowMore} className='yt-show-more-btn'>
                                    {tShowMore}
                                </button>
                            </div>
                        )}
                    </>
                ) : (
                    <div className='yt-feed-empty'>
                        <div className='yt-feed-empty-title'>
                            {isVi ? 'Không có video nào phù hợp' : 'No matching videos'}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    const renderRecentFeedView = () => {
        const filtered = recentMergedEntries.filter(ev => matchesStatus(ev.statusState));
        const paged = filtered.slice(0, gridLimit);

        if (paged.length === 0) {
            return (
                <div className='yt-feed-empty'>
                    <div className='yt-feed-empty-title'>
                        {isVi ? 'Không có video nào phù hợp' : 'No matching videos'}
                    </div>
                </div>
            );
        }

        return (
            <>
                <div className='yt-video-grid'>
                    {paged.map(ev => (
                        <VideoCard
                            key={ev.item.Id || ''}
                            entry={ev}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={config.statusFeed?.publishedLabel}
                            onPlay={handleCardPlayClick}
                            onContextMenu={handleCardMenuClick}
                            onSelectLibrary={handleChipClick}
                        />
                    ))}
                </div>
                {filtered.length > paged.length && (
                    <div className='yt-show-more-wrap'>
                        <button type='button' onClick={handleShowMore} className='yt-show-more-btn'>
                            {tShowMore}
                        </button>
                    </div>
                )}
            </>
        );
    };

    let mainContent: React.JSX.Element | null;
    if (isInitialLoading) {
        mainContent = (
            <div className='yt-video-grid'>
                {SKELETON_IDS.map(skId => (
                    <div key={skId} className='yt-skeleton-card' aria-hidden='true'>
                        <div className='yt-skeleton-thumb' />
                        <div className='yt-skeleton-meta'>
                            <div className='yt-skeleton-avatar' />
                            <div className='yt-skeleton-lines'>
                                <div className='yt-skeleton-line' />
                                <div className='yt-skeleton-line yt-skeleton-line--short' />
                            </div>
                        </div>
                    </div>
                ))}
            </div>
        );
    } else if (activeChip === CHIP_RECENT) {
        mainContent = renderRecentFeedView();
    } else if (selectedSection) {
        mainContent = renderSingleLibraryView();
    } else {
        mainContent = renderTopicsOverview();
    }

    return (
        <div ref={rootRef} className='jf-yt-home-root'>
            <div className='yt-chip-bar'>
                <div className='yt-chip-scroll' role='tablist' aria-label='Topics and Libraries'>
                    <button
                        type='button'
                        role='tab'
                        aria-selected={activeChip === CHIP_TOPICS}
                        data-chip-id={CHIP_TOPICS}
                        onClick={handleChipClick}
                        className={classNames('yt-chip', { 'is-active': activeChip === CHIP_TOPICS })}
                    >
                        {tTopicsChip}
                    </button>

                    {chipLibraries.map(entry => {
                        const isActive = activeChip === entry.appearance.id;
                        return (
                            <button
                                key={entry.lib.Id || entry.appearance.id}
                                type='button'
                                role='tab'
                                aria-selected={isActive}
                                data-chip-id={entry.appearance.id}
                                onClick={handleChipClick}
                                style={getCategoryStyle(entry.appearance)}
                                className={classNames('yt-chip', 'yt-chip--library', { 'is-active': isActive })}
                            >
                                <span className='yt-chip-icon'>
                                    {renderCategoryIcon(entry.appearance.icon, entry.lib.CollectionType)}
                                </span>
                                <span>{entry.isPlaylists ? tPlaylistsTitle : entry.appearance.label}</span>
                            </button>
                        );
                    })}

                    <button
                        type='button'
                        role='tab'
                        aria-selected={activeChip === CHIP_RECENT}
                        data-chip-id={CHIP_RECENT}
                        onClick={handleChipClick}
                        className={classNames('yt-chip', { 'is-active': activeChip === CHIP_RECENT })}
                    >
                        {tRecentChip}
                    </button>
                </div>

                {showStatusBar && (
                    <StatusFilterBar
                        value={statusFilter}
                        onChange={handleStatusFilterChange}
                        counts={statusCounts}
                        unpublishedLabel={config.statusFeed?.unpublishedLabel || 'Unpublished'}
                        publishedLabel={config.statusFeed?.publishedLabel || 'Published'}
                        feedLabel={config.statusFeed?.label}
                        compact
                        className='yt-chip-bar-status'
                    />
                )}
            </div>

            <div className='yt-feed-body'>
                {mainContent}
            </div>
        </div>
    );
};

export default YouTubeHome;
