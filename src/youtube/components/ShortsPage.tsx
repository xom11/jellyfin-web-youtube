import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';
import { BaseItemKind } from '@jellyfin/sdk/lib/generated-client/models/base-item-kind';
import { CollectionType } from '@jellyfin/sdk/lib/generated-client/models/collection-type';
import { ImageType } from '@jellyfin/sdk/lib/generated-client/models/image-type';
import { ItemSortBy } from '@jellyfin/sdk/lib/generated-client/models/item-sort-by';
import { SortOrder } from '@jellyfin/sdk/lib/generated-client/models/sort-order';
import { getLibraryApi } from '@jellyfin/sdk/lib/utils/api/library-api';
import { useQueries } from '@tanstack/react-query';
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

import { type ShortFormatIcon } from '../config';
import { useStatusFeed } from '../hooks/useStatusFeed';
import { useYouTubeConfigStatus } from '../hooks/useYouTubeConfig';
import { formatStatusTooltip, resolveStatusPlatform, type StatusFeedEntry } from '../statusFeed';
import {
    isLibraryHidden,
    type ResolvedLibraryAppearance,
    resolveLibraryAppearance
} from '../utils/configMatcher';
import { formatDurationTicks, formatRelativeDate, getWatchProgress } from '../utils/formatting';
import { isJellyfinItem4K, normalizeId } from '../utils/platform';
import {
    buildShortsQueueWindow,
    isExplicitShortSourceItem,
    isJellyfinItemShort,
    mergeAndSortShorts
} from '../utils/shorts';
import {
    FEED_ITEM_FIELDS,
    getCardThumbnailUrl,
    getStatusForPath,
    isVietnameseLocale,
    type VideoStatusState
} from '../utils/videoFeed';

import { PublishedPlatformBadgeSvg, ShortFormatLogoSvg } from './ShortsGlyph';
import { StatusFilterBar, type StatusFilterValue } from './StatusFilterBar';
import './ShortsPage.scss';

const SESSION_SHORTS_SOURCE_KEY = 'jfYtShortsSourceFilter';
const SESSION_SHORTS_STATUS_KEY = 'jfYtShortsStatusFilter';
const SKELETON_IDS = ['sh-1', 'sh-2', 'sh-3', 'sh-4', 'sh-5', 'sh-6'];

interface ShortsSourceLibrary {
    lib: BaseItemDto;
    normId: string;
    appearance: ResolvedLibraryAppearance;
    isExplicitSource: boolean;
}

interface EnrichedShortEntry {
    item: BaseItemDto;
    sourceLibId: string;
    sourceLabel: string;
    appearance: ResolvedLibraryAppearance;
    statusInfo: StatusFeedEntry | null;
    statusState: VideoStatusState;
}

function readStoredString(key: string, fallback: string): string {
    try {
        return window.sessionStorage.getItem(key) || fallback;
    } catch {
        return fallback;
    }
}

function writeStoredString(key: string, value: string): void {
    try {
        window.sessionStorage.setItem(key, value);
    } catch {
        // Ignore restricted storage
    }
}

async function fetchShortsForLibrary(
    api: NonNullable<ReturnType<typeof useApi>['api']>,
    userId: string,
    source: ShortsSourceLibrary,
    signal: AbortSignal
): Promise<BaseItemDto[]> {
    const libId = source.lib.Id || '';
    if (!libId) {
        return [];
    }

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
        limit: 400
    }, { signal });

    const items = res.data.Items || [];
    return items.filter(item => (
        source.isExplicitSource ?
            isExplicitShortSourceItem(item) :
            isJellyfinItemShort(item)
    ));
}

interface ShortsCardProps {
    entry: EnrichedShortEntry;
    index: number;
    api: ReturnType<typeof useApi>['api'];
    defaultServerId: string;
    publishedLabel?: string;
    platformLabels?: Record<string, string>;
    shortIcon?: ShortFormatIcon;
    onPlay: (event: React.MouseEvent<HTMLAnchorElement>) => void;
    onContextMenu: (event: React.MouseEvent<HTMLButtonElement>) => void;
}

const ShortsCard: FC<ShortsCardProps> = ({
    entry,
    index,
    api,
    defaultServerId,
    publishedLabel,
    platformLabels,
    shortIcon,
    onPlay,
    onContextMenu
}) => {
    const { item, sourceLabel, appearance, statusInfo } = entry;
    const itemId = item.Id || '';
    const serverId = item.ServerId || defaultServerId;
    const detailsUrl = appRouter.getRouteUrl(item, { serverId });
    const thumbUrl = getCardThumbnailUrl(api, item, 480);
    const durationLabel = formatDurationTicks(item.RunTimeTicks);
    const progress = getWatchProgress(item);
    const is4K = isJellyfinItem4K(item);
    const relativeDate = formatRelativeDate(item.DateCreated || item.PremiereDate);
    const subtitle = relativeDate ? `${sourceLabel} \u00b7 ${relativeDate}` : sourceLabel;
    const statusTooltip = statusInfo ? formatStatusTooltip(statusInfo, publishedLabel, platformLabels) : '';
    const statusPlatform = statusInfo ? resolveStatusPlatform(statusInfo) : 'youtube';

    return (
        <article className='jf-shorts-card'>
            <a
                href={detailsUrl}
                data-item-id={itemId}
                data-short-index={index}
                onClick={onPlay}
                className='jf-shorts-thumb-link'
                aria-label={item.Name || 'Play Short'}
            >
                {thumbUrl ? (
                    <img
                        src={thumbUrl}
                        alt={item.Name || ''}
                        loading='lazy'
                        decoding='async'
                        className='jf-shorts-thumb-img'
                    />
                ) : (
                    <div
                        className='jf-shorts-thumb-placeholder'
                        style={{ color: appearance.color }}
                    >
                        <ShortFormatLogoSvg size={30} icon={shortIcon} />
                    </div>
                )}

                <div className='jf-shorts-top-row'>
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
                    <span className='jf-shorts-pill' aria-hidden='true'>
                        <ShortFormatLogoSvg size={13} icon={shortIcon} />
                    </span>
                </div>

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
                        data-short-index={index}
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

export const ShortsPage: FC = () => {
    const { api, user, __legacyApiClient__ } = useApi();
    const { config, loaded: isConfigLoaded } = useYouTubeConfigStatus();
    const statusFeed = useStatusFeed(config);
    const { data: userViewsData, isPending: isViewsPending } = useUserViews({ userId: user?.Id });
    const isShortsDisabled = isConfigLoaded && config.shorts?.enabled === false;

    const [ sourceFilter, setSourceFilter ] = useState<string>(() => readStoredString(SESSION_SHORTS_SOURCE_KEY, 'all'));
    const [ statusFilter, setStatusFilter ] = useState<StatusFilterValue>(() => {
        const stored = readStoredString(SESSION_SHORTS_STATUS_KEY, 'all');
        return stored === 'published' || stored === 'unpublished' ? stored : 'all';
    });

    const isVi = isVietnameseLocale();
    const defaultServerId = __legacyApiClient__?.serverId() || '';
    const statusFeedUrl = (config.statusFeed?.url || '').trim();
    const isStatusFeedActive = Boolean(statusFeedUrl) && statusFeed.loaded;

    useEffect(() => {
        if (!isShortsDisabled) {
            return;
        }
        const hash = (window.location.hash || '').toLowerCase();
        if (hash.startsWith('#/shorts') || hash.startsWith('#!/shorts')) {
            window.location.replace('#/home');
        }
    }, [ isShortsDisabled ]);

    useEffect(() => {
        const handleRefresh = () => {
            void queryClient.invalidateQueries({ queryKey: ['YouTubeShorts'] });
        };

        Events.on(playbackManager, 'playbackstop', handleRefresh);
        Events.on(document, EventType.REFRESH_NEEDED, handleRefresh);

        return () => {
            Events.off(playbackManager, 'playbackstop', handleRefresh);
            Events.off(document, EventType.REFRESH_NEEDED, handleRefresh);
        };
    }, []);

    const sourceLibraries = useMemo<ShortsSourceLibrary[]>(() => {
        if (!isConfigLoaded || isShortsDisabled) {
            return [];
        }
        const items = userViewsData?.Items || [];
        const explicitSet = new Set<string>(config.shorts?.sourceLibraryIds || []);
        const result: ShortsSourceLibrary[] = [];

        items.forEach((lib, idx) => {
            if (!lib.Id || lib.CollectionType === CollectionType.Playlists) {
                return;
            }
            const normId = normalizeId(lib.Id);
            const isExplicitSource = explicitSet.has(normId);
            if (!isExplicitSource && isLibraryHidden(lib.Id, config)) {
                return;
            }
            result.push({
                lib,
                normId,
                appearance: resolveLibraryAppearance(lib, config, idx),
                isExplicitSource
            });
        });

        result.sort((a, b) => a.appearance.order - b.appearance.order);
        return result;
    }, [ config, isConfigLoaded, isShortsDisabled, userViewsData ]);

    const libraryQueries = useQueries({
        queries: sourceLibraries.map(src => ({
            queryKey: ['YouTubeShorts', 'Library', user?.Id, src.lib.Id, src.isExplicitSource],
            queryFn: async ({ signal }: { signal: AbortSignal }) => {
                if (!api || !user?.Id) {
                    return [] as BaseItemDto[];
                }
                return fetchShortsForLibrary(api, user.Id, src, signal);
            },
            enabled: Boolean(api && user?.Id && src.lib.Id && isConfigLoaded && !isShortsDisabled),
            staleTime: 60000,
            refetchOnWindowFocus: false
        }))
    });

    const allShorts = useMemo<EnrichedShortEntry[]>(() => {
        const sourceByNormId = new Map<string, ShortsSourceLibrary>();
        const lists: BaseItemDto[][] = [];

        sourceLibraries.forEach((src, idx) => {
            const items = libraryQueries[idx]?.data || [];
            if (items.length === 0) {
                return;
            }
            sourceByNormId.set(src.normId, src);
            for (const item of items) {
                if (item.Id) {
                    sourceByNormId.set(normalizeId(item.Id), src);
                }
            }
            lists.push(items);
        });

        const merged = mergeAndSortShorts(lists);
        return merged.map(item => {
            const matched = (item.Id ? sourceByNormId.get(normalizeId(item.Id)) : undefined)
                || (item.ParentId ? sourceByNormId.get(normalizeId(item.ParentId)) : undefined)
                || sourceLibraries[0];
            const st = getStatusForPath(item.Path, isStatusFeedActive, config, statusFeed);
            return {
                item,
                sourceLibId: matched?.normId || '',
                sourceLabel: matched?.appearance.label || matched?.lib.Name || 'Shorts',
                appearance: matched?.appearance || resolveLibraryAppearance({ Name: 'Shorts' }, config, 0),
                statusInfo: st.statusInfo,
                statusState: st.statusState
            };
        });
    }, [ config, isStatusFeedActive, libraryQueries, sourceLibraries, statusFeed ]);

    const sourceChipOptions = useMemo(() => {
        const counts = new Map<string, { id: string; label: string; count: number }>();
        for (const entry of allShorts) {
            if (!entry.sourceLibId) {
                continue;
            }
            const existing = counts.get(entry.sourceLibId);
            if (existing) {
                existing.count++;
            } else {
                counts.set(entry.sourceLibId, {
                    id: entry.sourceLibId,
                    label: entry.sourceLabel,
                    count: 1
                });
            }
        }
        return Array.from(counts.values());
    }, [ allShorts ]);

    const effectiveSourceFilter = useMemo(() => {
        if (sourceFilter === 'all') {
            return 'all';
        }
        return sourceChipOptions.some(opt => opt.id === sourceFilter) ? sourceFilter : 'all';
    }, [ sourceChipOptions, sourceFilter ]);

    const sourceScopedShorts = useMemo(() => {
        if (effectiveSourceFilter === 'all') {
            return allShorts;
        }
        return allShorts.filter(entry => entry.sourceLibId === effectiveSourceFilter);
    }, [ allShorts, effectiveSourceFilter ]);

    const statusCounts = useMemo(() => {
        let published = 0;
        let unpublished = 0;
        for (const entry of sourceScopedShorts) {
            if (entry.statusState === 'published') {
                published++;
            } else if (entry.statusState === 'unpublished') {
                unpublished++;
            }
        }
        return {
            all: sourceScopedShorts.length,
            published,
            unpublished
        };
    }, [ sourceScopedShorts ]);

    const visibleShorts = useMemo(() => {
        if (!isStatusFeedActive || statusFilter === 'all') {
            return sourceScopedShorts;
        }
        return sourceScopedShorts.filter(entry => entry.statusState === statusFilter);
    }, [ isStatusFeedActive, sourceScopedShorts, statusFilter ]);

    const handleSourceChipClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        const next = event.currentTarget.dataset.sourceId || 'all';
        setSourceFilter(next);
        writeStoredString(SESSION_SHORTS_SOURCE_KEY, next);
    }, []);

    const handleStatusFilterChange = useCallback((next: StatusFilterValue) => {
        setStatusFilter(next);
        writeStoredString(SESSION_SHORTS_STATUS_KEY, next);
    }, []);

    const playAt = useCallback((clickedIndex: number) => {
        const rawItems = visibleShorts.map(entry => entry.item);
        const queue = buildShortsQueueWindow(rawItems, clickedIndex);
        if (queue.items.length === 0) {
            return;
        }
        void playbackManager.play({
            items: queue.items,
            startIndex: queue.startIndex,
            fullscreen: true,
            startPositionTicks: 0
        });
    }, [ visibleShorts ]);

    const handlePlayAllClick = useCallback(() => {
        playAt(0);
    }, [ playAt ]);

    const handleCardPlayClick = useCallback((event: React.MouseEvent<HTMLAnchorElement>) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
        }
        const idxRaw = event.currentTarget.dataset.shortIndex;
        const idx = idxRaw ? parseInt(idxRaw, 10) : -1;
        if (idx < 0 || idx >= visibleShorts.length) {
            return;
        }
        event.preventDefault();
        playAt(idx);
    }, [ playAt, visibleShorts.length ]);

    const handleCardMenuClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        event.stopPropagation();

        const itemId = event.currentTarget.dataset.itemId;
        if (!itemId) {
            return;
        }
        const entry = visibleShorts.find(it => it.item.Id === itemId);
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
                void queryClient.invalidateQueries({ queryKey: ['YouTubeShorts'] });
            }
        }).catch(() => {
            // Ignore dismissed menu
        });
    }, [ user, visibleShorts ]);

    const isInitialLoading = !isConfigLoaded
        || isViewsPending
        || (sourceLibraries.length > 0 && libraryQueries.every(q => q.isPending && !q.data));
    const showStatusBar = isStatusFeedActive
        && (statusCounts.published + statusCounts.unpublished > 0 || statusFilter !== 'all');
    const title = config.shorts?.label || 'Shorts';
    const shortIcon = config.shorts?.icon;
    const isFbReels = shortIcon === 'facebook-reels';

    if (isShortsDisabled) {
        return null;
    }

    if (isInitialLoading) {
        return (
            <div className={classNames('jf-shorts-root', { 'jf-shorts-root--fb-reels': isFbReels })}>
                <div className='jf-shorts-grid'>
                    {SKELETON_IDS.map(skId => (
                        <div key={skId} className='jf-shorts-skeleton' aria-hidden='true' />
                    ))}
                </div>
            </div>
        );
    }

    return (
        <div className={classNames('jf-shorts-root', { 'jf-shorts-root--fb-reels': isFbReels })}>
            <header className='jf-shorts-header'>
                <div className='jf-shorts-title-group'>
                    <span className='jf-shorts-title-badge'>
                        <ShortFormatLogoSvg size={22} icon={shortIcon} />
                    </span>
                    <h1 className='jf-shorts-title'>{title}</h1>
                    <span className='jf-hl-count'>{visibleShorts.length} clip</span>
                </div>

                {visibleShorts.length > 0 && (
                    <button
                        type='button'
                        className='jf-shorts-play-btn'
                        onClick={handlePlayAllClick}
                    >
                        <svg viewBox='0 0 24 24' width='18' height='18' fill='currentColor' aria-hidden='true'>
                            <path d='M8 5v14l11-7z' />
                        </svg>
                        <span>{isVi ? 'Phát tất cả' : 'Play feed'}</span>
                    </button>
                )}
            </header>

            {(sourceChipOptions.length > 1 || showStatusBar) && (
                <div className='jf-shorts-filters'>
                    {sourceChipOptions.length > 1 && (
                        <div className='yt-status-filter-bar yt-status-filter-bar--compact' role='group' aria-label='Shorts source filter'>
                            <button
                                type='button'
                                data-source-id='all'
                                onClick={handleSourceChipClick}
                                aria-pressed={effectiveSourceFilter === 'all'}
                                className={classNames('yt-status-filter-chip', { 'is-active': effectiveSourceFilter === 'all' })}
                            >
                                <span>{isVi ? 'Tất cả' : 'All'}</span>
                                <span className='yt-status-filter-count'>{allShorts.length}</span>
                            </button>
                            {sourceChipOptions.map(opt => {
                                const active = effectiveSourceFilter === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type='button'
                                        data-source-id={opt.id}
                                        onClick={handleSourceChipClick}
                                        aria-pressed={active}
                                        className={classNames('yt-status-filter-chip', { 'is-active': active })}
                                    >
                                        <span>{opt.label}</span>
                                        <span className='yt-status-filter-count'>{opt.count}</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {showStatusBar && (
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
                    )}
                </div>
            )}

            {visibleShorts.length > 0 ? (
                <div className='jf-shorts-grid'>
                    {visibleShorts.map((entry, idx) => (
                        <ShortsCard
                            key={entry.item.Id || `${entry.sourceLibId}-${idx}`}
                            entry={entry}
                            index={idx}
                            api={api}
                            defaultServerId={defaultServerId}
                            publishedLabel={config.statusFeed?.publishedLabel}
                            platformLabels={config.statusFeed?.platformLabels}
                            shortIcon={shortIcon}
                            onPlay={handleCardPlayClick}
                            onContextMenu={handleCardMenuClick}
                        />
                    ))}
                </div>
            ) : (
                <div className='jf-hl-empty'>
                    {isVi ? `Chưa có clip ${title} nào phù hợp` : `No matching ${title} found`}
                </div>
            )}
        </div>
    );
};

export default ShortsPage;
