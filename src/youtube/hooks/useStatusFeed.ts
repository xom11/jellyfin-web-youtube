import { useEffect, useState } from 'react';

import type { YouTubeWebConfig } from '../config';
import {
    type StatusFeedState,
    getCachedStatusFeed,
    loadStatusFeed,
    subscribeStatusFeed
} from '../statusFeed';

import { useYouTubeConfig } from './useYouTubeConfig';

const MIN_POLL_INTERVAL_MS = 15000;
const DEFAULT_POLL_INTERVAL_MS = 60000;

/**
 * Subscribes a React component to the optional external status feed and keeps it refreshed.
 */
export function useStatusFeed(configOverride?: YouTubeWebConfig): StatusFeedState {
    const fallbackConfig = useYouTubeConfig();
    const activeConfig = configOverride || fallbackConfig;
    const [ feed, setFeed ] = useState<StatusFeedState>(() => getCachedStatusFeed());

    const feedUrl = activeConfig.statusFeed?.url?.trim() || '';
    const rawPollMs = activeConfig.statusFeed?.pollIntervalMs;
    const pollIntervalMs = typeof rawPollMs === 'number' && Number.isFinite(rawPollMs) && rawPollMs > 0 ?
        Math.max(rawPollMs, MIN_POLL_INTERVAL_MS) :
        DEFAULT_POLL_INTERVAL_MS;

    useEffect(() => {
        setFeed(getCachedStatusFeed());
        const unsubscribe = subscribeStatusFeed(setFeed);

        return unsubscribe;
    }, []);

    useEffect(() => {
        if (!feedUrl) {
            return;
        }

        void loadStatusFeed(activeConfig);

        const timer = window.setInterval(() => {
            void loadStatusFeed(activeConfig, true);
        }, pollIntervalMs);

        return () => {
            window.clearInterval(timer);
        };
    }, [ activeConfig, feedUrl, pollIntervalMs ]);

    return feed;
}

export default useStatusFeed;
