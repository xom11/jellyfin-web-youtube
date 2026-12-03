import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import { ItemFields } from '@jellyfin/sdk/lib/generated-client/models/item-fields';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { SortOrder } from '@jellyfin/sdk/lib/generated-client/models/sort-order';
import { getImageApi } from '@jellyfin/sdk/lib/utils/api/image-api';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import React, { type FC, useCallback, useEffect, useMemo, useState } from 'react';

import itemContextMenu from 'components/itemContextMenu';
import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import { EventType } from 'constants/eventType';
import { useUserViews } from 'hooks/api/useUserViews';
import { useApi } from 'hooks/useApi';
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

import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';
import './YouTubeHome.scss';

const SESSION_CHIP_KEY = 'jfYtHomeActiveChip';
const SESSION_STATUS_KEY = 'jfYtHomeStatusFilter';
const ALL_FEED_PER_LIB_LIMIT = 48;
const SINGLE_LIB_PAGE_STEP = 60;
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
}

interface EnrichedFeedItem {
    item: BaseItemDto;
    lib: BaseItemDto;
    appearance: ResolvedLibraryAppearance;
    statusInfo: StatusFeedEntry | null;
    statusState: 'published' | 'unpublished' | null;
}

interface FolderShortcut {
    id: string;
    name: string;
    url: string;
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
        // Ignore private browsing / restricted storage failures
    }
}

function readInitialStatusFilter(): StatusFilterValue {
    const raw = readSessionValue(SESSION_STATUS_KEY, 'all');
    if (raw === 'published' || raw === 'unpublished' || raw === 'all') {
        return raw;
    }
    return 'all';
}

function getCategoryStyle(appearance: ResolvedLibraryAppearance): React.CSSProperties {
    return {
        ['--yt-cat-color' as string]: appearance.color,
        ['--yt-cat-rgb' as string]: appearance.rgb,
        ['--yt-cat-strong' as string]: appearance.strongColor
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

    if (key.indexOf('film') !== -1 || key.indexOf('movie') !== -1 || collectionType === 'movies') {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z' />
            </svg>
        );
    }

    if (key.indexOf('tv') !== -1 || key.indexOf('show') !== -1 || collectionType === 'tvshows') {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M21 3H3a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5v2h8v-2h5a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm0 14H3V5h18v12z' />
            </svg>
        );
    }

    if (key.indexOf('music') !== -1 || key.indexOf('audio') !== -1 || collectionType === 'music' || collectionType === 'musicvideos') {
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

    if (key.indexOf('star') !== -1 || key.indexOf('fav') !== -1 || key.indexOf('heart') !== -1) {
        return (
            <svg viewBox='0 0 24 24' width='16' height='16' fill='currentColor' aria-hidden='true'>
                <path d='M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z' />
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

function getDateSortValue(item: BaseItemDto): number {
    const raw = item.DateCreated || item.PremiereDate || '';
    if (!raw) {
        return 0;
    }
    const parsed = Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
}

export const YouTubeHome: FC = () => {
    const { api, user, __legacyApiClient__ } = useApi();
    const config = useYouTubeConfig();
    const statusFeed = useStatusFeed(config);
    const { data: userViewsData, isPending: isViewsPending } = useUserViews({ userId: user?.Id });

    const [ activeChip, setActiveChip ] = useState<string>(() => readSessionValue(SESSION_CHIP_KEY, 'all'));
    const [ statusFilter, setStatusFilter ] = useState<StatusFilterValue>(() => readInitialStatusFilter());
    const [ libraryLimit, setLibraryLimit ] = useState<number>(SINGLE_LIB_PAGE_STEP);

    const visibleLibraries = useMemo<VisibleLibraryEntry[]>(() => {
        const items = userViewsData?.Items || [];
        return items
            .filter(lib => Boolean(lib.Id) && !isLibraryHidden(lib.Id, config))
            .map((lib, idx) => ({
                lib,
                appearance: resolveLibraryAppearance(lib, config, idx),
                idx
            }))
            .sort((a, b) => (
                a.appearance.order !== b.appearance.order ?
                    a.appearance.order - b.appearance.order :
                    a.idx - b.idx
            ))
            .map(entry => ({
                lib: entry.lib,
                appearance: entry.appearance
            }));
    }, [ userViewsData, config ]);

    const selectedLibrary = useMemo<VisibleLibraryEntry | undefined>(() => {
        if (activeChip === 'all') {
            return undefined;
        }
        return visibleLibraries.find(entry => entry.appearance.id === activeChip);
    }, [ activeChip, visibleLibraries ]);

    useEffect(() => {
        if (!isViewsPending && activeChip !== 'all' && visibleLibraries.length > 0 && !selectedLibrary) {
            setActiveChip('all');
            writeSessionValue(SESSION_CHIP_KEY, 'all');
        }
    }, [ activeChip, isViewsPending, selectedLibrary, visibleLibraries.length ]);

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

    const allLibrariesQueries = useQueries({
        queries: visibleLibraries.map(entry => ({
            queryKey: ['YouTubeHome', 'AllFeed', user?.Id, entry.lib.Id, ALL_FEED_PER_LIB_LIMIT],
            queryFn: async ({ signal }: { signal: AbortSignal }) => {
                if (!api || !user?.Id || !entry.lib.Id) {
                    return [] as BaseItemDto[];
                }
                const response = await getLibraryApi(api).getItems({
                    userId: user.Id,
                    parentId: entry.lib.Id,
                    recursive: true,
                    includeItemTypes: [
                        BaseItemKind.Video,
                        BaseItemKind.Movie,
                        BaseItemKind.Episode
                    ],
                    sortBy: [ItemSortBy.DateCreated],
                    sortOrder: [SortOrder.Descending],
                    fields: FEED_ITEM_FIELDS,
                    enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
                    imageTypeLimit: 1,
                    enableUserData: true,
                    limit: ALL_FEED_PER_LIB_LIMIT
                }, { signal });

                return response.data.Items || [];
            },
            enabled: activeChip === 'all' && Boolean(api && user?.Id && entry.lib.Id),
            staleTime: 60000,
            refetchOnWindowFocus: false
        }))
    });

    const singleLibraryQuery = useQuery({
        queryKey: ['YouTubeHome', 'LibraryFeed', user?.Id, selectedLibrary?.lib.Id, libraryLimit],
        queryFn: async ({ signal }) => {
            if (!api || !user?.Id || !selectedLibrary?.lib.Id) {
                return { items: [] as BaseItemDto[], totalRecordCount: 0 };
            }

            const response = await getLibraryApi(api).getItems({
                userId: user.Id,
                parentId: selectedLibrary.lib.Id,
                recursive: true,
                includeItemTypes: [
                    BaseItemKind.Video,
                    BaseItemKind.Movie,
                    BaseItemKind.Episode
                ],
                sortBy: [ItemSortBy.DateCreated],
                sortOrder: [SortOrder.Descending],
                fields: FEED_ITEM_FIELDS,
                enableImageTypes: [ImageType.Primary, ImageType.Thumb, ImageType.Backdrop],
                imageTypeLimit: 1,
                enableUserData: true,
                limit: libraryLimit
            }, { signal });

            return {
                items: response.data.Items || [],
                totalRecordCount: response.data.TotalRecordCount ?? (response.data.Items?.length || 0)
            };
        },
        enabled: Boolean(selectedLibrary && api && user?.Id && selectedLibrary.lib.Id),
        placeholderData: keepPreviousData,
        staleTime: 60000,
        refetchOnWindowFocus: false
    });

    const defaultServerId = __legacyApiClient__?.serverId() || '';

    const folderShortcutsQuery = useQuery({
        queryKey: [
            'YouTubeHome',
            'FolderShortcuts',
            user?.Id,
            selectedLibrary?.lib.Id,
            selectedLibrary?.appearance.folderDepth
        ],
        queryFn: async ({ signal }): Promise<FolderShortcut[]> => {
            if (!api || !user?.Id || !selectedLibrary?.lib.Id) {
                return [];
            }

            const libId = selectedLibrary.lib.Id;
            const depth = selectedLibrary.appearance.folderDepth;
            const serverId = selectedLibrary.lib.ServerId || defaultServerId;

            const directResponse = await getLibraryApi(api).getItems({
                userId: user.Id,
                parentId: libId,
                recursive: false,
                sortBy: [ItemSortBy.SortName],
                sortOrder: [SortOrder.Ascending],
                fields: [ItemFields.Path],
                limit: 60
            }, { signal });

            const directFolders = (directResponse.data.Items || []).filter(
                item => Boolean(item.IsFolder && item.Id)
            );

            if (depth >= 2 && directFolders.length > 0) {
                const branchFolders = directFolders.slice(0, 8);
                const subLists = await Promise.all(
                    branchFolders.map(async parentFolder => {
                        if (!parentFolder.Id) {
                            return [];
                        }
                        const childRes = await getLibraryApi(api).getItems({
                            userId: user.Id,
                            parentId: parentFolder.Id,
                            recursive: false,
                            sortBy: [ItemSortBy.SortName],
                            sortOrder: [SortOrder.Ascending],
                            limit: 30
                        }, { signal });

                        const childFolders = (childRes.data.Items || []).filter(
                            child => Boolean(child.IsFolder && child.Id)
                        );

                        if (childFolders.length === 0) {
                            return [{
                                id: parentFolder.Id,
                                name: parentFolder.Name || 'Folder',
                                url: `#/list?parentId=${parentFolder.Id}&serverId=${parentFolder.ServerId || serverId}`
                            }];
                        }

                        return childFolders.map(child => ({
                            id: child.Id!,
                            name: parentFolder.Name ? `${parentFolder.Name} / ${child.Name || 'Folder'}` : (child.Name || 'Folder'),
                            url: `#/list?parentId=${child.Id}&serverId=${child.ServerId || serverId}`
                        }));
                    })
                );

                const flattened: FolderShortcut[] = [];
                for (const list of subLists) {
                    for (const entry of list) {
                        flattened.push(entry);
                    }
                }
                return flattened;
            }

            return directFolders.map(folder => ({
                id: folder.Id!,
                name: folder.Name || 'Folder',
                url: `#/list?parentId=${folder.Id}&serverId=${folder.ServerId || serverId}`
            }));
        },
        enabled: Boolean(selectedLibrary && api && user?.Id && selectedLibrary.lib.Id),
        staleTime: 120000,
        refetchOnWindowFocus: false
    });

    const statusFeedUrl = (config.statusFeed?.url || '').trim();
    const isStatusFeedActive = Boolean(statusFeedUrl) && statusFeed.loaded;

    const rawFeedItems = useMemo<Array<{ item: BaseItemDto; lib: BaseItemDto; appearance: ResolvedLibraryAppearance }>>(() => {
        if (selectedLibrary) {
            const items = singleLibraryQuery.data?.items || [];
            return items.map(item => ({
                item,
                lib: selectedLibrary.lib,
                appearance: selectedLibrary.appearance
            }));
        }

        const merged: Array<{ item: BaseItemDto; lib: BaseItemDto; appearance: ResolvedLibraryAppearance }> = [];
        const seenIds = new Set<string>();

        for (let i = 0; i < visibleLibraries.length; i++) {
            const libEntry = visibleLibraries[i];
            const items = allLibrariesQueries[i]?.data || [];
            for (const item of items) {
                const normId = normalizeId(item.Id);
                if (!normId || seenIds.has(normId)) {
                    continue;
                }
                seenIds.add(normId);
                merged.push({
                    item,
                    lib: libEntry.lib,
                    appearance: libEntry.appearance
                });
            }
        }

        merged.sort((a, b) => getDateSortValue(b.item) - getDateSortValue(a.item));
        return merged;
    }, [ allLibrariesQueries, selectedLibrary, singleLibraryQuery.data?.items, visibleLibraries ]);

    const enrichedItems = useMemo<EnrichedFeedItem[]>(() => {
        return rawFeedItems.map(entry => {
            if (!isStatusFeedActive) {
                return {
                    ...entry,
                    statusInfo: null,
                    statusState: null
                };
            }

            const key = matchStatusKey(entry.item.Path, config.statusFeed?.keyRules);
            if (!key) {
                return {
                    ...entry,
                    statusInfo: null,
                    statusState: null
                };
            }

            const info = getItemStatusInfo(entry.item.Path, config, statusFeed);
            return {
                ...entry,
                statusInfo: info,
                statusState: info ? 'published' : 'unpublished'
            };
        });
    }, [ config, isStatusFeedActive, rawFeedItems, statusFeed ]);

    const statusCounts = useMemo(() => {
        let published = 0;
        let unpublished = 0;
        for (const entry of enrichedItems) {
            if (entry.statusState === 'published') {
                published++;
            } else if (entry.statusState === 'unpublished') {
                unpublished++;
            }
        }
        return {
            all: enrichedItems.length,
            published,
            unpublished
        };
    }, [ enrichedItems ]);

    const displayedItems = useMemo(() => {
        if (!isStatusFeedActive || statusFilter === 'all') {
            return enrichedItems;
        }
        return enrichedItems.filter(entry => entry.statusState === statusFilter);
    }, [ enrichedItems, isStatusFeedActive, statusFilter ]);

    const itemsById = useMemo(() => {
        const map = new Map<string, EnrichedFeedItem>();
        for (const entry of displayedItems) {
            if (entry.item.Id) {
                map.set(entry.item.Id, entry);
            }
        }
        return map;
    }, [ displayedItems ]);

    const handleChipClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const nextChip = event.currentTarget.dataset.chipId || 'all';
        setActiveChip(nextChip);
        setLibraryLimit(SINGLE_LIB_PAGE_STEP);
        writeSessionValue(SESSION_CHIP_KEY, nextChip);
    }, []);

    const handleStatusFilterChange = useCallback((nextFilter: StatusFilterValue) => {
        setStatusFilter(nextFilter);
        writeSessionValue(SESSION_STATUS_KEY, nextFilter);
    }, []);

    const handleShowMore = useCallback(() => {
        setLibraryLimit(prev => prev + SINGLE_LIB_PAGE_STEP);
    }, []);

    const handleCardPlayClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }

        const itemId = event.currentTarget.dataset.itemId;
        if (!itemId) {
            return;
        }

        const entry = itemsById.get(itemId);
        if (!entry) {
            return;
        }

        event.preventDefault();
        const progress = getWatchProgress(entry.item);
        void playbackManager.play({
            items: [entry.item],
            fullscreen: true,
            startPositionTicks: progress.positionTicks
        });
    }, [ itemsById ]);

    const handleCardMenuClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();

        const itemId = event.currentTarget.dataset.itemId;
        if (!itemId) {
            return;
        }

        const entry = itemsById.get(itemId);
        if (!entry) {
            return;
        }

        void itemContextMenu.show({
            item: entry.item,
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
            // Context menu closed without action
        });
    }, [ itemsById, user ]);

    const isFeedLoading = useMemo(() => {
        if (isViewsPending) {
            return true;
        }
        if (selectedLibrary) {
            return singleLibraryQuery.isPending && !singleLibraryQuery.data;
        }
        if (visibleLibraries.length === 0) {
            return false;
        }
        return allLibrariesQueries.some(q => q.isPending) && rawFeedItems.length === 0;
    }, [
        allLibrariesQueries,
        isViewsPending,
        rawFeedItems.length,
        selectedLibrary,
        singleLibraryQuery.data,
        singleLibraryQuery.isPending,
        visibleLibraries.length
    ]);

    const showStatusBar = isStatusFeedActive
        && (statusCounts.published + statusCounts.unpublished > 0 || statusFilter !== 'all');

    const totalLibraryCount = singleLibraryQuery.data?.totalRecordCount ?? 0;
    const loadedLibraryCount = singleLibraryQuery.data?.items.length ?? 0;
    const hasMoreInLibrary = Boolean(selectedLibrary && totalLibraryCount > loadedLibraryCount);

    const openLibraryUrl = selectedLibrary ?
        appRouter.getRouteUrl(selectedLibrary.lib, {
            context: selectedLibrary.lib.CollectionType
        }) :
        '#/home';

    const folderShortcuts = folderShortcutsQuery.data || [];

    let feedContent: React.JSX.Element;
    if (isFeedLoading) {
        feedContent = (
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
    } else if (displayedItems.length === 0) {
        feedContent = (
            <div className='yt-feed-empty'>
                <div className='yt-feed-empty-title'>No videos found</div>
                <div>Try switching library filters or status filters above.</div>
            </div>
        );
    } else {
        feedContent = (
            <>
                <div className='yt-video-grid'>
                    {displayedItems.map(entry => {
                        const { item, appearance, statusInfo } = entry;
                        const itemId = item.Id || '';
                        const serverId = item.ServerId || defaultServerId;
                        const detailsUrl = appRouter.getRouteUrl(item, { serverId });
                        const thumbUrl = getCardThumbnailUrl(api, item);
                        const durationLabel = formatDurationTicks(item.RunTimeTicks);
                        const progress = getWatchProgress(item);
                        const is4K = isJellyfinItem4K(item);
                        const relativeDate = formatRelativeDate(item.DateCreated || item.PremiereDate);
                        const channelLabel = statusInfo?.channel
                            || (item.SeriesName ? `${item.SeriesName} \u00b7 ${appearance.label}` : appearance.label);
                        const subtitle = relativeDate ? `${channelLabel} \u00b7 ${relativeDate}` : channelLabel;
                        const statusTooltip = statusInfo ?
                            formatStatusTooltip(statusInfo, config.statusFeed?.publishedLabel) :
                            '';

                        return (
                            <article key={itemId} className='yt-card'>
                                <a
                                    href={detailsUrl}
                                    data-item-id={itemId}
                                    onClick={handleCardPlayClick}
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
                                        onClick={handleChipClick}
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
                                            onClick={handleCardPlayClick}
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
                            </article>
                        );
                    })}
                </div>

                {hasMoreInLibrary && (
                    <div className='yt-show-more-wrap'>
                        <button
                            type='button'
                            onClick={handleShowMore}
                            disabled={singleLibraryQuery.isFetching}
                            className='yt-show-more-btn'
                        >
                            {singleLibraryQuery.isFetching ? 'Loading...' : 'Show more'}
                        </button>
                    </div>
                )}
            </>
        );
    }

    return (
        <div className='jf-yt-home-root'>
            <div className='yt-chip-bar'>
                <div className='yt-chip-scroll' role='tablist' aria-label='Libraries'>
                    <button
                        type='button'
                        role='tab'
                        aria-selected={activeChip === 'all'}
                        data-chip-id='all'
                        onClick={handleChipClick}
                        className={classNames('yt-chip', { 'is-active': activeChip === 'all' })}
                    >
                        All
                    </button>

                    {visibleLibraries.map(entry => {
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
                                <span>{entry.appearance.label}</span>
                            </button>
                        );
                    })}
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
                {selectedLibrary && (folderShortcuts.length > 0 || openLibraryUrl) && (
                    <div className='yt-folder-shelf'>
                        <div className='yt-folder-shelf-header'>
                            <span className='yt-folder-shelf-title'>{selectedLibrary.appearance.label}</span>
                            <a href={openLibraryUrl} className='yt-folder-shelf-open'>
                                <span>Open Library</span>
                                <span aria-hidden='true'>&rarr;</span>
                            </a>
                        </div>

                        {folderShortcuts.length > 0 && (
                            <div className='yt-folder-pills'>
                                {folderShortcuts.map(folder => (
                                    <a
                                        key={folder.id}
                                        href={folder.url}
                                        className='yt-folder-pill'
                                    >
                                        <svg viewBox='0 0 24 24' width='15' height='15' fill='currentColor' aria-hidden='true'>
                                            <path d='M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2z' />
                                        </svg>
                                        <span>{folder.name}</span>
                                    </a>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {feedContent}
            </div>
        </div>
    );
};

export default YouTubeHome;
