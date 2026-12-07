import type { YouTubeWebConfig } from './config';
import { matchStatusKey } from './utils/configMatcher';
import { formatShortDate } from './utils/formatting';

export type StatusPlatform = 'youtube' | 'facebook-reels';

export interface StatusFeedEntry {
    channel?: string;
    publishAt?: string;
    videoId?: string;
    url?: string;
    platform?: StatusPlatform;
}

export interface StatusFeedState {
    loaded: boolean;
    version: number;
    items: Record<string, StatusFeedEntry>;
}

const DEFAULT_POLL_INTERVAL_MS = 60000;

let cachedState: StatusFeedState = {
    loaded: false,
    version: 0,
    items: {}
};
let lastSignature = JSON.stringify(cachedState.items);
let lastFetchedUrl = '';
let lastFetchedAt = 0;
let inFlightPromise: Promise<StatusFeedState> | null = null;
let inFlightUrl = '';
let inFlightRequestId = 0;
let latestRequestId = 0;
const listeners = new Set<(state: StatusFeedState) => void>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function getStringField(
    obj: Record<string, unknown>,
    primaryKey: string,
    secondaryKey?: string
): string | undefined {
    const primary = obj[primaryKey];
    if (typeof primary === 'string' && primary.trim()) {
        return primary.trim();
    }

    if (secondaryKey) {
        const secondary = obj[secondaryKey];
        if (typeof secondary === 'string' && secondary.trim()) {
            return secondary.trim();
        }
    }

    return undefined;
}

function normalizeFeedEntry(rawEntry: Record<string, unknown>): StatusFeedEntry {
    const entry: StatusFeedEntry = {};
    const channel = getStringField(rawEntry, 'channel');
    const publishAt = getStringField(rawEntry, 'publishAt', 'publish_at');
    const videoId = getStringField(rawEntry, 'videoId', 'video_id');
    const url = getStringField(rawEntry, 'url');
    const rawPlatform = getStringField(rawEntry, 'platform')?.toLowerCase();

    if (channel) {
        entry.channel = channel;
    }
    if (publishAt) {
        entry.publishAt = publishAt;
    }
    if (videoId) {
        entry.videoId = videoId;
    }
    if (url) {
        entry.url = url;
    }
    if (rawPlatform === 'facebook-reels' || rawPlatform === 'fb-reels' || rawPlatform === 'facebook') {
        entry.platform = 'facebook-reels';
    } else if (rawPlatform === 'youtube') {
        entry.platform = 'youtube';
    }

    return entry;
}

function normalizeFeedPayload(raw: unknown): Record<string, StatusFeedEntry> {
    if (!isPlainObject(raw)) {
        return {};
    }

    const sourceMap = isPlainObject(raw['items']) ? raw['items'] : raw;
    const keys = Object.keys(sourceMap).sort((a, b) => {
        if (a < b) {
            return -1;
        }
        return a > b ? 1 : 0;
    });

    const items: Record<string, StatusFeedEntry> = {};
    for (const rawKey of keys) {
        const rawEntry = sourceMap[rawKey];
        if (!isPlainObject(rawEntry)) {
            continue;
        }

        const normalizedKey = rawKey.replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalizedKey) {
            continue;
        }

        items[normalizedKey] = normalizeFeedEntry(rawEntry);
    }

    return items;
}

function notifyListeners(state: StatusFeedState): void {
    listeners.forEach((listener) => {
        try {
            listener(state);
        } catch {
            // Ignore listener errors to avoid breaking other subscribers
        }
    });
}

export function getCachedStatusFeed(): StatusFeedState {
    return cachedState;
}

export function subscribeStatusFeed(listener: (state: StatusFeedState) => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export async function loadStatusFeed(
    config: YouTubeWebConfig,
    force?: boolean
): Promise<StatusFeedState> {
    const feedUrl = (config.statusFeed?.url || '').trim();
    if (!feedUrl) {
        lastFetchedUrl = '';
        lastFetchedAt = 0;

        if (cachedState.loaded || Object.keys(cachedState.items).length > 0) {
            cachedState = {
                loaded: false,
                version: cachedState.version + 1,
                items: {}
            };
            lastSignature = JSON.stringify(cachedState.items);
            notifyListeners(cachedState);
        }

        return cachedState;
    }

    const pollInterval = typeof config.statusFeed?.pollIntervalMs === 'number'
        && Number.isFinite(config.statusFeed.pollIntervalMs)
        && config.statusFeed.pollIntervalMs > 0 ?
        config.statusFeed.pollIntervalMs :
        DEFAULT_POLL_INTERVAL_MS;

    const now = Date.now();
    if (!force && cachedState.loaded && lastFetchedUrl === feedUrl && now - lastFetchedAt < pollInterval) {
        return cachedState;
    }

    if (!force && inFlightPromise && inFlightUrl === feedUrl) {
        return inFlightPromise;
    }

    if (typeof fetch !== 'function') {
        return cachedState;
    }

    const requestId = ++latestRequestId;
    inFlightRequestId = requestId;
    const requestPromise = (async () => {
        try {
            const response = await fetch(feedUrl, { cache: 'no-store' });
            if (!response.ok) {
                return cachedState;
            }

            const raw = (await response.json()) as unknown;
            if (requestId !== latestRequestId) {
                return cachedState;
            }

            const nextItems = normalizeFeedPayload(raw);
            const nextSignature = JSON.stringify(nextItems);
            const wasLoaded = cachedState.loaded;

            lastFetchedUrl = feedUrl;
            lastFetchedAt = Date.now();

            if (!wasLoaded || nextSignature !== lastSignature) {
                cachedState = {
                    loaded: true,
                    version: cachedState.version + 1,
                    items: nextItems
                };
                lastSignature = nextSignature;
                notifyListeners(cachedState);
            }

            return cachedState;
        } catch {
            return cachedState;
        } finally {
            if (inFlightRequestId === requestId) {
                inFlightPromise = null;
                inFlightUrl = '';
            }
        }
    })();

    inFlightPromise = requestPromise;
    inFlightUrl = feedUrl;
    return requestPromise;
}

export function getItemStatusInfo(
    rawPath: string | null | undefined,
    config: YouTubeWebConfig,
    feed?: StatusFeedState
): StatusFeedEntry | null {
    const targetFeed = feed || cachedState;
    const key = matchStatusKey(rawPath, config.statusFeed?.keyRules);
    if (!key) {
        return null;
    }

    if (Object.prototype.hasOwnProperty.call(targetFeed.items, key)) {
        return targetFeed.items[key];
    }

    return null;
}

export function resolveStatusPlatform(
    info: StatusFeedEntry | null | undefined
): StatusPlatform {
    return info?.platform === 'facebook-reels' ? 'facebook-reels' : 'youtube';
}

export function formatStatusTooltip(
    info: StatusFeedEntry | null,
    label?: string,
    platformLabels?: Record<string, string>
): string {
    if (!info) {
        return '';
    }

    const platform = resolveStatusPlatform(info);
    const overrideLabel = platformLabels?.[platform]?.trim();
    const baseLabel = overrideLabel || (label || '').trim() || 'Published';
    const parts: string[] = [baseLabel];

    if (!overrideLabel && platform === 'facebook-reels' && !/(reels|facebook)/i.test(baseLabel)) {
        parts.push('Facebook Reels');
    }

    if (info.channel) {
        parts.push(info.channel);
    }

    if (info.publishAt) {
        const shortDate = formatShortDate(info.publishAt);
        if (shortDate) {
            parts.push(shortDate);
        }
    }

    return parts.join(' \u00b7 ');
}
