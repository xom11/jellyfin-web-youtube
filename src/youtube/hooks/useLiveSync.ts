import { OutboundWebSocketMessageType } from '@jellyfin/sdk/lib/websocket';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef } from 'react';

import { playbackManager } from 'components/playback/playbackmanager';
import { useApi } from 'hooks/useApi';
import { history as routerHistory } from 'RootAppRouter';
import Events from 'utils/events';

import { triggerLegacyCardRefresh } from '../components/LegacyCardEnhancer';
import { isVideoRoute } from '../utils/platform';

const BUNDLE_RELOAD_SESSION_KEY = 'jf_yt_reloaded_bundle_hash';
const BUNDLE_UPDATE_HIDDEN_THRESHOLD_MS = 60_000;
const VISIBILITY_REFRESH_THRESHOLD_MS = 15_000;

function isPlaybackBusy(): boolean {
    if (isVideoRoute()) {
        return true;
    }
    if (document.body.classList.contains('jf-mini-active')) {
        return true;
    }
    if (document.querySelector('.videoPlayerContainer.jf-mini-mode, .videoPlayerContainer.jf-mini-player, .videoPlayerContainer video')) {
        return true;
    }
    try {
        return Boolean(playbackManager.isPlaying());
    } catch {
        return false;
    }
}

function getCurrentBundleHash(): string {
    const scripts = document.querySelectorAll('script[src]');
    for (const script of Array.from(scripts)) {
        const src = script.getAttribute('src') || '';
        const match = /main\.jellyfin\.bundle\.js\?([^"'#\s]+)/.exec(src);
        if (match?.[1]) {
            return match[1];
        }
    }
    return '';
}

export function useLiveSync(): void {
    const queryClient = useQueryClient();
    const { api, __legacyApiClient__ } = useApi();

    const syncTimerRef = useRef(0);
    const hiddenAtRef = useRef(0);
    const pendingRefreshRef = useRef(false);
    const bundleCheckInFlightRef = useRef(false);

    const runSyncRefresh = useCallback(() => {
        if (document.visibilityState === 'hidden' || isVideoRoute()) {
            pendingRefreshRef.current = true;
            return;
        }
        pendingRefreshRef.current = false;

        void queryClient.invalidateQueries()
            .then(() => {
                if (document.visibilityState === 'visible' && !isVideoRoute()) {
                    triggerLegacyCardRefresh();
                }
            })
            .catch(() => undefined);

        triggerLegacyCardRefresh();
    }, [queryClient]);

    const scheduleSyncRefresh = useCallback((delayMs: number) => {
        if (syncTimerRef.current) {
            window.clearTimeout(syncTimerRef.current);
        }
        syncTimerRef.current = window.setTimeout(() => {
            syncTimerRef.current = 0;
            runSyncRefresh();
        }, delayMs);
    }, [runSyncRefresh]);

    const checkForBundleUpdate = useCallback(async () => {
        const currentHash = getCurrentBundleHash();
        if (!currentHash || isPlaybackBusy() || bundleCheckInFlightRef.current) {
            return;
        }

        bundleCheckInFlightRef.current = true;
        try {
            const res = await fetch('./index.html', { cache: 'no-store' });
            if (!res.ok) {
                return;
            }
            const html = await res.text();
            const match = /main\.jellyfin\.bundle\.js\?([^"'#\s<>]+)/.exec(html);
            const nextHash = match?.[1] || '';
            if (!nextHash || nextHash === currentHash || isPlaybackBusy()) {
                return;
            }

            try {
                if (window.sessionStorage?.getItem(BUNDLE_RELOAD_SESSION_KEY) === nextHash) {
                    return;
                }
                window.sessionStorage?.setItem(BUNDLE_RELOAD_SESSION_KEY, nextHash);
            } catch {
                /* Ignore storage restrictions. */
            }

            window.location.reload();
        } catch {
            /* Ignore transient fetch errors during background resume. */
        } finally {
            bundleCheckInFlightRef.current = false;
        }
    }, []);

    useEffect(() => {
        const onReportPlayback = () => scheduleSyncRefresh(150);
        const onPlaybackStop = () => scheduleSyncRefresh(350);
        const onPlaybackStart = () => triggerLegacyCardRefresh();
        const onPlayerChange = () => triggerLegacyCardRefresh();

        Events.on(playbackManager, 'reportplayback', onReportPlayback);
        Events.on(playbackManager, 'playbackstop', onPlaybackStop);
        Events.on(playbackManager, 'playbackstart', onPlaybackStart);
        Events.on(playbackManager, 'playerchange', onPlayerChange);

        const onRouteChange = () => {
            if (!isVideoRoute() && pendingRefreshRef.current) {
                pendingRefreshRef.current = false;
                scheduleSyncRefresh(300);
            }
        };

        const onVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                hiddenAtRef.current = Date.now();
                return;
            }
            if (document.visibilityState !== 'visible') {
                return;
            }

            const hiddenMs = hiddenAtRef.current ? Date.now() - hiddenAtRef.current : 0;
            hiddenAtRef.current = 0;

            if (isVideoRoute()) {
                if (hiddenMs >= VISIBILITY_REFRESH_THRESHOLD_MS) {
                    pendingRefreshRef.current = true;
                }
                return;
            }

            if (pendingRefreshRef.current || hiddenMs >= VISIBILITY_REFRESH_THRESHOLD_MS) {
                pendingRefreshRef.current = false;
                runSyncRefresh();
            }

            if (hiddenMs >= BUNDLE_UPDATE_HIDDEN_THRESHOLD_MS && !isPlaybackBusy()) {
                void checkForBundleUpdate();
            }
        };

        const unlistenHistory = routerHistory.listen(onRouteChange);
        window.addEventListener('hashchange', onRouteChange);
        window.addEventListener('popstate', onRouteChange);
        window.addEventListener('viewshow', onRouteChange);
        document.addEventListener('visibilitychange', onVisibilityChange);

        return () => {
            if (syncTimerRef.current) {
                window.clearTimeout(syncTimerRef.current);
                syncTimerRef.current = 0;
            }
            unlistenHistory();
            window.removeEventListener('hashchange', onRouteChange);
            window.removeEventListener('popstate', onRouteChange);
            window.removeEventListener('viewshow', onRouteChange);
            document.removeEventListener('visibilitychange', onVisibilityChange);

            Events.off(playbackManager, 'reportplayback', onReportPlayback);
            Events.off(playbackManager, 'playbackstop', onPlaybackStop);
            Events.off(playbackManager, 'playbackstart', onPlaybackStart);
            Events.off(playbackManager, 'playerchange', onPlayerChange);
        };
    }, [checkForBundleUpdate, runSyncRefresh, scheduleSyncRefresh]);

    useEffect(() => {
        if (!api) {
            return undefined;
        }

        const unsubUserData = api.subscribe(
            [OutboundWebSocketMessageType.UserDataChanged],
            () => scheduleSyncRefresh(150)
        );
        const unsubLibrary = api.subscribe(
            [OutboundWebSocketMessageType.LibraryChanged],
            () => scheduleSyncRefresh(1800)
        );

        return () => {
            unsubUserData();
            unsubLibrary();
        };
    }, [api, scheduleSyncRefresh]);

    useEffect(() => {
        if (!__legacyApiClient__) {
            return undefined;
        }

        const onReconnect = () => {
            scheduleSyncRefresh(600);
        };

        Events.on(__legacyApiClient__, 'websocketopen', onReconnect);
        window.addEventListener('online', onReconnect);

        return () => {
            Events.off(__legacyApiClient__, 'websocketopen', onReconnect);
            window.removeEventListener('online', onReconnect);
        };
    }, [__legacyApiClient__, scheduleSyncRefresh]);
}
