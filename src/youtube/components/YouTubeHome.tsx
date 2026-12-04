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

import { renderLibraryGlyph } from './LibraryBrandIcon';
import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';
import './YouTubeHome.scss';

const SESSION_STATUS_KEY = 'jfYtHomeStatusFilter';
const FLAT_GRID_LIMIT = 8;
const STRIP_DISPLAY_LIMIT = 12;
const SKELETON_IDS = ['sk-1', 'sk-2', 'sk-3', 'sk-4', 'sk-5', 'sk-6'];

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
    statusInfo: StatusFeedEntry | null;
    statusState: VideoStatusState;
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
        ['--jf-hl-color' as string]: appearance.color,
        ['--jf-hl-rgb' as string]: appearance.rgb,
        ['--jf-hl-strong' as string]: appearance.strongColor
    };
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

function getStatusForPath(
    rawPath: string | null | undefined,
    isStatusFeedActive: boolean,
    config: ReturnType<typeof useYouTubeConfig>,
    statusFeed: ReturnType<typeof useStatusFeed>
): { statusInfo: StatusFeedEntry | null; statusState: VideoStatusState } {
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

function addItemsToMap(map: Map<string, BaseItemDto>, items: BaseItemDto[]): void {
    for (const item of items) {
        if (item.Id) {
            map.set(item.Id, item);
        }
    }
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

const YouTubeLogoSvg: FC = () => (
    <svg viewBox='0 0 24 17' aria-hidden='true'>
        <rect width='24' height='17' rx='4.2' fill='#ff0033' />
        <path d='M9.8 12.2V4.8L16 8.5l-6.2 3.7z' fill='#ffffff' />
    </svg>
);

interface HomeVideoCardProps {
    entry: EnrichedVideoEntry;
    api: ReturnType<typeof useApi>['api'];
    defaultServerId: string;
    publishedLabel?: string;
    onPlay: (event: React.MouseEvent<HTMLAnchorElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
    compact?: boolean;
}

const HomeVideoCard: FC<HomeVideoCardProps> = ({
    entry,
    api,
    defaultServerId,
    publishedLabel,
    onPlay,
    onContextMenu,
    compact = false
}) => {
    const { item, appearance, statusInfo } = entry;
    const itemId = item.Id || '';
    const serverId = item.ServerId || defaultServerId;
    const detailsUrl = appRouter.getRouteUrl(item, { serverId });
    const thumbUrl = getCardThumbnailUrl(api, item);
    const durationLabel = formatDurationTicks(item.RunTimeTicks);
    const progress = getWatchProgress(item);
    const is4K = isJellyfinItem4K(item);
    const relativeDate = formatRelativeDate(item.DateCreated || item.PremiereDate);
    const subtitle = relativeDate ? `${appearance.label} \u00b7 ${relativeDate}` : appearance.label;
    const statusTooltip = statusInfo ? formatStatusTooltip(statusInfo, publishedLabel) : '';

    return (
        <article className={classNames('jf-hl-video-card', { 'jf-hl-video-card--strip': compact })}>
            <a
                href={detailsUrl}
                data-item-id={itemId}
                onClick={onPlay}
                className='jf-hl-thumb-link'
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
                        {renderLibraryGlyph(appearance.icon, entry.lib.CollectionType, 28)}
                    </div>
                )}

                {(statusInfo || is4K) && (
                    <div className='jf-hl-top-badges'>
                        {statusInfo && (
                            <span className='jf-hl-yt-tag' title={statusTooltip} aria-label={statusTooltip}>
                                <YouTubeLogoSvg />
                            </span>
                        )}
                        {is4K && <span className='jf-hl-4k-tag'>4K</span>}
                    </div>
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

type ResumeCardProps = React.ComponentProps<typeof HomeVideoCard>;

interface HomeResumeSectionProps {
    entries: ResumeCardProps['entry'][];
    title: string;
    api: ResumeCardProps['api'];
    defaultServerId: ResumeCardProps['defaultServerId'];
    publishedLabel?: string;
    onPlay: ResumeCardProps['onPlay'];
    onContextMenu: ResumeCardProps['onContextMenu'];
}

const RESUME_SECTION_STYLE = {
    ['--jf-hl-color' as string]: '#ff4e45',
    ['--jf-hl-rgb' as string]: '255, 0, 51',
    ['--jf-hl-strong' as string]: '#ff6b63'
};

function shouldShowResumeSection(entryCount: number, statusFilter: StatusFilterValue): boolean {
    return entryCount > 0 && statusFilter === 'all';
}

const HomeResumeSection: FC<HomeResumeSectionProps> = ({
    entries,
    title,
    api,
    defaultServerId,
    publishedLabel,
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
                    onPlay={onPlay}
                    onContextMenu={onContextMenu}
                    compact
                />
            ))}
        </div>
    </section>
);

export const YouTubeHome: FC = () => {
    const { api, user, __legacyApiClient__ } = useApi();
    const config = useYouTubeConfig();
    const statusFeed = useStatusFeed(config);
    const { data: userViewsData, isPending: isViewsPending } = useUserViews({ userId: user?.Id });
    const [ statusFilter, setStatusFilter ] = useState<StatusFilterValue>(() => readInitialStatusFilter());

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

    const librarySections = useMemo<SectionRenderItem[]>(() => {
        return visibleLibraries.map((entry, idx) => ({
            entry,
            data: sectionQueries[idx]?.data
        }));
    }, [ visibleLibraries, sectionQueries ]);

    const playlistSection = useMemo(
        () => librarySections.find(sec => sec.entry.isPlaylists),
        [ librarySections ]
    );

    const defaultServerId = __legacyApiClient__?.serverId() || '';
    const statusFeedUrl = (config.statusFeed?.url || '').trim();
    const isStatusFeedActive = Boolean(statusFeedUrl) && statusFeed.loaded;

    const buildEnrichedEntry = useCallback((
        item: BaseItemDto,
        libEntry: VisibleLibraryEntry
    ): EnrichedVideoEntry => {
        const st = getStatusForPath(item.Path, isStatusFeedActive, config, statusFeed);
        return {
            item,
            lib: libEntry.lib,
            appearance: libEntry.appearance,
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

    const statusCounts = useMemo(() => {
        let all = 0;
        let published = 0;
        let unpublished = 0;

        for (const sec of librarySections) {
            if (sec.entry.isPlaylists || !sec.data) {
                continue;
            }
            for (const video of sec.data.allVideos) {
                const st = getStatusForPath(video.Path, isStatusFeedActive, config, statusFeed);
                all++;
                if (st.statusState === 'published') {
                    published++;
                } else if (st.statusState === 'unpublished') {
                    unpublished++;
                }
            }
        }

        return { all, published, unpublished };
    }, [ config, isStatusFeedActive, librarySections, statusFeed ]);

    const allKnownItemsById = useMemo(
        () => collectKnownItems(resumeEntries, librarySections),
        [ librarySections, resumeEntries ]
    );

    const handleStatusFilterChange = useCallback((nextFilter: StatusFilterValue) => {
        setStatusFilter(nextFilter);
        writeStatusFilter(nextFilter);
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

    const matchesStatus = useCallback((state: VideoStatusState) => {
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

    const renderTopicCardsGrid = (topics: LeafTopicEntry[], libEntry: VisibleLibraryEntry) => {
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
                                    {isStatusFeedActive && stats.pub > 0 && statusFilter === 'all' && (
                                        <span className='jf-hl-topic-yt-pill'>
                                            <YouTubeLogoSvg />
                                            <span>{stats.pub} YT</span>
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

    const renderLibrarySection = (sec: SectionRenderItem): React.JSX.Element | null => {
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
                <section
                    key={`section-${entry.appearance.id}`}
                    className='jf-hl-section'
                    style={getCategoryStyle(entry.appearance)}
                >
                    {renderSectionHeader(
                        entry.appearance.label,
                        entry.appearance,
                        entry.lib.CollectionType,
                        libRoute,
                        data.totalCount > 0 ? `${data.totalCount} video` : ''
                    )}
                    {topicGrid}
                    {rootVideos.length > 0 && (
                        <div className='jf-hl-videos'>
                            {rootVideos.map(ev => (
                                <HomeVideoCard
                                    key={ev.item.Id || ''}
                                    entry={ev}
                                    api={api}
                                    defaultServerId={defaultServerId}
                                    publishedLabel={config.statusFeed?.publishedLabel}
                                    onPlay={handleCardPlayClick}
                                    onContextMenu={handleCardMenuClick}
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
            <section
                key={`section-${entry.appearance.id}`}
                className='jf-hl-section'
                style={getCategoryStyle(entry.appearance)}
            >
                {renderSectionHeader(
                    entry.appearance.label,
                    entry.appearance,
                    entry.lib.CollectionType,
                    libRoute,
                    countText
                )}
                <div className={isStrip ? 'jf-hl-strip' : 'jf-hl-videos'}>
                    {shown.map(ev => (
                        <HomeVideoCard
                            key={ev.item.Id || ''}
                            entry={ev}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={config.statusFeed?.publishedLabel}
                            onPlay={handleCardPlayClick}
                            onContextMenu={handleCardMenuClick}
                            compact={isStrip}
                        />
                    ))}
                    {isStrip && filteredVideos.length > STRIP_DISPLAY_LIMIT && (
                        <a href={libRoute} className='jf-hl-more-card'>
                            <span>{tViewAll} {filteredVideos.length} video</span>
                            <span aria-hidden='true'>&rarr;</span>
                        </a>
                    )}
                </div>
            </section>
        );
    };

    const renderPlaylistsSection = (): React.JSX.Element | null => {
        if (!playlistSection?.data || playlistSection.data.playlists.length === 0 || statusFilter !== 'all') {
            return null;
        }
        const plLib = playlistSection.entry;
        const playlists = playlistSection.data.playlists;
        const plUrl = `#/list?parentId=${plLib.lib.Id}&serverId=${plLib.lib.ServerId || defaultServerId}`;

        return (
            <section
                key={`section-${plLib.appearance.id}`}
                className='jf-hl-section'
                style={getCategoryStyle(plLib.appearance)}
            >
                {renderSectionHeader(
                    tPlaylistsTitle,
                    plLib.appearance,
                    CollectionType.Playlists,
                    plUrl,
                    `${playlists.length}`
                )}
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
                                        {count > 0 ? `${count} video` : tPlaylistsTitle}
                                    </span>
                                </a>

                                <div className='jf-hl-video-meta'>
                                    <a href={url} className='jf-hl-video-title' title={playlist.Name || undefined}>
                                        {playlist.Name || 'Playlist'}
                                    </a>
                                    <button
                                        type='button'
                                        data-item-id={plId}
                                        onClick={handleCardMenuClick}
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

    if (isInitialLoading) {
        return (
            <div className='jf-hl-root'>
                <div className='jf-hl-folders'>
                    {SKELETON_IDS.map(skId => (
                        <div key={skId} className='jf-hl-skeleton-card' aria-hidden='true' />
                    ))}
                </div>
            </div>
        );
    }

    const resumeSectionEl = shouldShowResumeSection(resumeEntries.length, statusFilter) ? (
        <HomeResumeSection
            key='resume-section'
            entries={resumeEntries}
            title={tContinueWatching}
            api={api}
            defaultServerId={defaultServerId}
            publishedLabel={config.statusFeed?.publishedLabel}
            onPlay={handleCardPlayClick}
            onContextMenu={handleCardMenuClick}
        />
    ) : null;
    const playlistsEl = renderPlaylistsSection();
    const librarySectionEls = librarySections.map(sec => renderLibrarySection(sec));
    const sectionsOut = [ resumeSectionEl, playlistsEl, ...librarySectionEls ].filter(
        (el): el is React.JSX.Element => Boolean(el)
    );

    return (
        <div className='jf-hl-root'>
            {showStatusBar && (
                <div className='jf-hl-top-filter'>
                    <StatusFilterBar
                        value={statusFilter}
                        onChange={handleStatusFilterChange}
                        counts={statusCounts}
                        allLabel={config.statusFeed?.allLabel || (isVi ? 'Tất cả' : 'All')}
                        unpublishedLabel={config.statusFeed?.unpublishedLabel || 'Unpublished'}
                        publishedLabel={config.statusFeed?.publishedLabel || 'Published'}
                        feedLabel={config.statusFeed?.label}
                        compact
                    />
                </div>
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
