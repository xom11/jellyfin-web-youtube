import { useEffect } from 'react';
import type { BaseItemDto } from '@jellyfin/sdk/lib/generated-client/models/base-item-dto';

import { playbackManager } from 'components/playback/playbackmanager';
import { appRouter } from 'components/router/appRouter';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import { history as routerHistory } from 'RootAppRouter';
import Events from 'utils/events';

import {
    isAuthRoute,
    isHomeRoute,
    isVideoRoute,
    normalizeId,
    parseVideoRouteHash
} from '../utils/platform';

const BOOT_TS = Date.now();
const COLD_BOOT_READY_TIMEOUT_MS = 6000;
const POST_STOP_REPLAY_GUARD_MS = 4000;
const PLAYBACK_FALLBACK_TIMEOUT_MS = 6000;

let initialVideoDeepLink = parseVideoRouteHash(window.location.hash || '');

function getCurrentPlayingItem(): BaseItemDto | null {
    try {
        const player = playbackManager.getCurrentPlayer();
        return player ? playbackManager.currentItem(player) : null;
    } catch {
        return null;
    }
}

function getCurrentPlayingItemId(): string {
    const item = getCurrentPlayingItem();
    return item?.Id ? normalizeId(item.Id) : '';
}

function getResumeTicks(item: BaseItemDto): number {
    const ud = item.UserData;
    if (!ud || ud.Played) {
        return 0;
    }
    if (typeof ud.PlaybackPositionTicks === 'number' && ud.PlaybackPositionTicks > 0) {
        return Math.floor(ud.PlaybackPositionTicks);
    }
    return 0;
}

export function useVideoDeepLink(): void {
    useEffect(() => {
        let videoUrlSyncTimer = 0;
        let videoDeepLinkTimer = 0;
        let playbackFallbackTimer = 0;
        let deepLinkInFlight = false;
        let deepLinkWaitTries = 0;
        let lastKnownPlayingItemId = '';
        let lastStoppedItemId = '';
        let lastStoppedAt = 0;

        const clearTimers = () => {
            if (videoUrlSyncTimer) {
                window.clearTimeout(videoUrlSyncTimer);
                videoUrlSyncTimer = 0;
            }
            if (videoDeepLinkTimer) {
                window.clearTimeout(videoDeepLinkTimer);
                videoDeepLinkTimer = 0;
            }
            if (playbackFallbackTimer) {
                window.clearTimeout(playbackFallbackTimer);
                playbackFallbackTimer = 0;
            }
        };

        const syncVideoRouteUrl = (): boolean => {
            if (!isVideoRoute()) {
                return false;
            }
            const item = getCurrentPlayingItem();
            const itemId = item?.Id ? String(item.Id).trim() : '';
            if (!itemId) {
                return false;
            }

            lastKnownPlayingItemId = normalizeId(itemId);
            initialVideoDeepLink = null;

            const serverId = String(item?.ServerId || ServerConnections.currentApiClient()?.serverId() || '').trim();
            const serverParam = serverId ? `&serverId=${encodeURIComponent(serverId)}` : '';
            const desiredHash = `#/video?id=${encodeURIComponent(itemId)}${serverParam}`;

            if ((window.location.hash || '') !== desiredHash) {
                try {
                    // replaceState updates the address bar without firing hashchange or router navigation.
                    window.history.replaceState(window.history.state, '', desiredHash);
                } catch {
                    /* Ignore history API restrictions. */
                }
            }
            return true;
        };

        const scheduleVideoRouteUrlSync = () => {
            if (videoUrlSyncTimer) {
                window.clearTimeout(videoUrlSyncTimer);
                videoUrlSyncTimer = 0;
            }
            syncVideoRouteUrl();
            const delays = [80, 120, 200];
            let step = 0;
            const tick = () => {
                videoUrlSyncTimer = 0;
                if (!isVideoRoute()) {
                    return;
                }
                syncVideoRouteUrl();
                if (step < delays.length) {
                    const nextDelay = delays[step];
                    step += 1;
                    videoUrlSyncTimer = window.setTimeout(tick, nextDelay);
                }
            };
            const firstDelay = delays[step];
            step += 1;
            videoUrlSyncTimer = window.setTimeout(tick, firstDelay);
        };

        const getReadyApiContext = (preferredServerId?: string) => {
            const apiClient = preferredServerId ?
                ServerConnections.getApiClient(preferredServerId) :
                ServerConnections.currentApiClient();
            if (!apiClient || (typeof apiClient.isLoggedIn === 'function' && !apiClient.isLoggedIn())) {
                return null;
            }
            const userId = apiClient.getCurrentUserId();
            if (!userId) {
                return null;
            }
            return { apiClient, userId };
        };

        const openVideoDeepLink = async (itemId: string, serverId?: string): Promise<void> => {
            if (!itemId || deepLinkInFlight) {
                return;
            }
            deepLinkInFlight = true;
            try {
                const ctx = getReadyApiContext(serverId);
                if (!ctx) {
                    return;
                }

                if (getCurrentPlayingItemId() === normalizeId(itemId)) {
                    syncVideoRouteUrl();
                    return;
                }

                const sid = (serverId || ctx.apiClient.serverId() || '').trim();
                const serverParam = sid ? `&serverId=${encodeURIComponent(sid)}` : '';
                const detailsRoute = `/details?id=${encodeURIComponent(itemId)}${serverParam}`;

                let item: BaseItemDto | null = null;
                try {
                    item = await ctx.apiClient.getItem(ctx.userId, itemId);
                } catch {
                    void appRouter.show(detailsRoute);
                    return;
                }

                if (!item || !item.Id) {
                    void appRouter.show(detailsRoute);
                    return;
                }

                const resumeTicks = getResumeTicks(item);
                const playOptions: {
                    ids: string[];
                    serverId: string;
                    fullscreen: boolean;
                    startPositionTicks?: number;
                } = {
                    ids: [item.Id],
                    serverId: sid,
                    fullscreen: true
                };
                if (resumeTicks > 0) {
                    playOptions.startPositionTicks = resumeTicks;
                }

                try {
                    await playbackManager.play(playOptions);
                } catch {
                    void appRouter.show(detailsRoute);
                    return;
                }

                if (playbackFallbackTimer) {
                    window.clearTimeout(playbackFallbackTimer);
                }
                playbackFallbackTimer = window.setTimeout(() => {
                    playbackFallbackTimer = 0;
                    if (
                        isVideoRoute()
                        && !getCurrentPlayingItemId()
                        && !document.querySelector('.videoPlayerContainer video')
                    ) {
                        void appRouter.show(detailsRoute);
                    }
                }, PLAYBACK_FALLBACK_TIMEOUT_MS);
            } finally {
                deepLinkInFlight = false;
            }
        };

        const handleColdBootDeepLink = () => {
            if (!initialVideoDeepLink) {
                return;
            }
            if (
                Date.now() - BOOT_TS > COLD_BOOT_READY_TIMEOUT_MS
                || isAuthRoute()
                || (!isVideoRoute() && !isHomeRoute())
            ) {
                initialVideoDeepLink = null;
                return;
            }

            const ctx = getReadyApiContext(initialVideoDeepLink.serverId);
            if (!ctx) {
                if (Date.now() - BOOT_TS < COLD_BOOT_READY_TIMEOUT_MS) {
                    videoDeepLinkTimer = window.setTimeout(() => scheduleVideoDeepLinkCheck(true), 200);
                } else {
                    initialVideoDeepLink = null;
                }
                return;
            }

            if (getCurrentPlayingItemId()) {
                initialVideoDeepLink = null;
                return;
            }

            const target = initialVideoDeepLink;
            initialVideoDeepLink = null;
            deepLinkWaitTries = 0;
            void openVideoDeepLink(target.itemId, target.serverId);
        };

        const scheduleVideoDeepLinkCheck = (fromBoot: boolean) => {
            if (videoDeepLinkTimer) {
                window.clearTimeout(videoDeepLinkTimer);
                videoDeepLinkTimer = 0;
            }

            if (initialVideoDeepLink) {
                handleColdBootDeepLink();
                return;
            }

            if (fromBoot || isAuthRoute()) {
                deepLinkWaitTries = 0;
                return;
            }

            const params = parseVideoRouteHash(window.location.hash || '');
            if (!params?.itemId) {
                deepLinkWaitTries = 0;
                return;
            }

            const curId = getCurrentPlayingItemId();
            if (curId === normalizeId(params.itemId)) {
                deepLinkWaitTries = 0;
                syncVideoRouteUrl();
                return;
            }

            if (
                !curId
                && normalizeId(params.itemId) === lastStoppedItemId
                && Date.now() - lastStoppedAt < POST_STOP_REPLAY_GUARD_MS
            ) {
                return;
            }

            if (deepLinkInFlight) {
                return;
            }

            if (!getReadyApiContext(params.serverId)) {
                if (deepLinkWaitTries < 24) {
                    deepLinkWaitTries += 1;
                    videoDeepLinkTimer = window.setTimeout(() => scheduleVideoDeepLinkCheck(false), 250);
                }
                return;
            }

            deepLinkWaitTries = 0;
            void openVideoDeepLink(params.itemId, params.serverId);
        };

        const onPlaybackStart = () => {
            lastStoppedItemId = '';
            lastStoppedAt = 0;
            if (playbackFallbackTimer) {
                window.clearTimeout(playbackFallbackTimer);
                playbackFallbackTimer = 0;
            }
            const curId = getCurrentPlayingItemId();
            if (curId) {
                lastKnownPlayingItemId = curId;
            }
            scheduleVideoRouteUrlSync();
        };

        const onPlayerChange = () => {
            scheduleVideoRouteUrlSync();
        };

        const onPlaybackStop = () => {
            const stoppedId = getCurrentPlayingItemId() || lastKnownPlayingItemId;
            if (stoppedId) {
                lastStoppedItemId = stoppedId;
                lastStoppedAt = Date.now();
            }
            lastKnownPlayingItemId = '';
            if (playbackFallbackTimer) {
                window.clearTimeout(playbackFallbackTimer);
                playbackFallbackTimer = 0;
            }
        };

        const onRouteChange = () => {
            if (isAuthRoute() || (!isVideoRoute() && !isHomeRoute())) {
                initialVideoDeepLink = null;
                if (videoDeepLinkTimer) {
                    window.clearTimeout(videoDeepLinkTimer);
                    videoDeepLinkTimer = 0;
                }
                if (playbackFallbackTimer) {
                    window.clearTimeout(playbackFallbackTimer);
                    playbackFallbackTimer = 0;
                }
                return;
            }

            if (isVideoRoute()) {
                if (!syncVideoRouteUrl()) {
                    scheduleVideoDeepLinkCheck(false);
                }
                scheduleVideoRouteUrlSync();
            } else if (initialVideoDeepLink) {
                scheduleVideoDeepLinkCheck(true);
            }
        };

        const onViewBeforeShow = (e: globalThis.Event) => {
            const target = e.target as HTMLElement | null;
            if (target?.id === 'videoOsdPage') {
                syncVideoRouteUrl();
            }
        };

        const onSignedIn = () => {
            if (initialVideoDeepLink) {
                scheduleVideoDeepLinkCheck(true);
            } else if (isVideoRoute()) {
                scheduleVideoDeepLinkCheck(false);
            }
        };

        const unlistenHistory = routerHistory.listen(onRouteChange);
        window.addEventListener('hashchange', onRouteChange);
        window.addEventListener('popstate', onRouteChange);
        window.addEventListener('viewshow', onRouteChange);
        document.addEventListener('viewbeforeshow', onViewBeforeShow, true);

        Events.on(playbackManager, 'playbackstart', onPlaybackStart);
        Events.on(playbackManager, 'playerchange', onPlayerChange);
        Events.on(playbackManager, 'playbackstop', onPlaybackStop);
        Events.on(ServerConnections, 'localusersignedin', onSignedIn);

        if (initialVideoDeepLink) {
            scheduleVideoDeepLinkCheck(true);
        } else if (isVideoRoute() && !syncVideoRouteUrl()) {
            scheduleVideoDeepLinkCheck(false);
        }

        return () => {
            clearTimers();
            unlistenHistory();
            window.removeEventListener('hashchange', onRouteChange);
            window.removeEventListener('popstate', onRouteChange);
            window.removeEventListener('viewshow', onRouteChange);
            document.removeEventListener('viewbeforeshow', onViewBeforeShow, true);

            Events.off(playbackManager, 'playbackstart', onPlaybackStart);
            Events.off(playbackManager, 'playerchange', onPlayerChange);
            Events.off(playbackManager, 'playbackstop', onPlaybackStop);
            Events.off(ServerConnections, 'localusersignedin', onSignedIn);
        };
    }, []);
}
