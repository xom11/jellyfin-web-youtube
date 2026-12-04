import { normalizeId } from './platform';

export const SHORT_MAX_DURATION_TICKS = 185 * 10_000_000;
export const SHORT_MAX_ASPECT_RATIO = 0.85;
export const DEFAULT_SHORTS_QUEUE_LIMIT = 100;

export type VideoFormatFilterValue = 'all' | 'long' | 'short';

export interface MediaStreamDimensions {
    Type?: string | null;
    Width?: number | null;
    Height?: number | null;
}

export interface ShortCandidateItem {
    Id?: string | null;
    Name?: string | null;
    SortName?: string | null;
    Width?: number | null;
    Height?: number | null;
    PrimaryImageAspectRatio?: number | null;
    RunTimeTicks?: number | null;
    MediaSources?: Array<{
        MediaStreams?: MediaStreamDimensions[] | null;
    }> | null;
    DateCreated?: string | null;
    PremiereDate?: string | null;
}

function toPositiveFinite(value: number | null | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function getItemDimensions(
    item: ShortCandidateItem | null | undefined
): { width: number; height: number } {
    if (!item) {
        return { width: 0, height: 0 };
    }

    const directWidth = toPositiveFinite(item.Width);
    const directHeight = toPositiveFinite(item.Height);
    if (directWidth > 0 && directHeight > 0) {
        return { width: directWidth, height: directHeight };
    }

    const streams = item.MediaSources?.[0]?.MediaStreams;
    if (Array.isArray(streams)) {
        for (const stream of streams) {
            if (stream?.Type !== 'Video') {
                continue;
            }
            const sw = toPositiveFinite(stream.Width);
            const sh = toPositiveFinite(stream.Height);
            if (sw > 0 && sh > 0) {
                return { width: sw, height: sh };
            }
        }
    }

    return { width: 0, height: 0 };
}

export function isJellyfinItemShort(
    item: ShortCandidateItem | null | undefined
): boolean {
    if (!item) {
        return false;
    }

    const runtime = toPositiveFinite(item.RunTimeTicks);
    if (runtime > 0 && runtime > SHORT_MAX_DURATION_TICKS) {
        return false;
    }

    const { width, height } = getItemDimensions(item);
    if (width > 0 && height > 0) {
        return (width / height) <= SHORT_MAX_ASPECT_RATIO;
    }

    const aspect = toPositiveFinite(item.PrimaryImageAspectRatio);
    if (aspect > 0) {
        return aspect <= SHORT_MAX_ASPECT_RATIO;
    }

    return false;
}

export function isExplicitShortSourceItem(
    item: ShortCandidateItem | null | undefined
): boolean {
    if (!item) {
        return false;
    }

    if (isJellyfinItemShort(item)) {
        return true;
    }

    const runtime = toPositiveFinite(item.RunTimeTicks);
    if (runtime > 0 && runtime > SHORT_MAX_DURATION_TICKS) {
        return false;
    }

    const { width, height } = getItemDimensions(item);
    const aspect = toPositiveFinite(item.PrimaryImageAspectRatio);
    return width === 0 && height === 0 && aspect === 0;
}

export function classifyVideosByFormat<T extends ShortCandidateItem>(
    items: readonly T[]
): { longVideos: T[]; shortVideos: T[] } {
    const longVideos: T[] = [];
    const shortVideos: T[] = [];

    for (const item of items) {
        if (isJellyfinItemShort(item)) {
            shortVideos.push(item);
        } else {
            longVideos.push(item);
        }
    }

    return { longVideos, shortVideos };
}

function getItemTimestampMs(item: ShortCandidateItem): number {
    const raw = item.DateCreated || item.PremiereDate;
    if (!raw) {
        return 0;
    }
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

export function mergeAndSortShorts<T extends ShortCandidateItem>(
    lists: ReadonlyArray<ReadonlyArray<T>>
): T[] {
    const seen = new Set<string>();
    const combined: Array<{ item: T; ts: number; order: number }> = [];
    let order = 0;

    for (const list of lists) {
        for (const item of list) {
            const normId = normalizeId(item.Id);
            if (normId) {
                if (seen.has(normId)) {
                    continue;
                }
                seen.add(normId);
            }
            combined.push({
                item,
                ts: getItemTimestampMs(item),
                order: order++
            });
        }
    }

    combined.sort((a, b) => {
        if (b.ts !== a.ts) {
            return b.ts - a.ts;
        }
        return a.order - b.order;
    });

    return combined.map(entry => entry.item);
}

export function buildShortsQueueWindow<T>(
    items: readonly T[],
    clickedIndex: number,
    maxSize = DEFAULT_SHORTS_QUEUE_LIMIT
): { items: T[]; startIndex: number } {
    if (items.length === 0) {
        return { items: [], startIndex: 0 };
    }

    const safeIndex = Math.max(0, Math.min(items.length - 1, Math.floor(clickedIndex) || 0));
    const safeLimit = Number.isFinite(maxSize) && maxSize > 0 ?
        Math.floor(maxSize) :
        DEFAULT_SHORTS_QUEUE_LIMIT;

    if (items.length <= safeLimit) {
        return {
            items: items.slice(),
            startIndex: safeIndex
        };
    }

    const halfBefore = Math.floor(safeLimit / 2);
    let windowStart = Math.max(0, safeIndex - halfBefore);
    let windowEnd = windowStart + safeLimit;

    if (windowEnd > items.length) {
        windowEnd = items.length;
        windowStart = Math.max(0, windowEnd - safeLimit);
    }

    return {
        items: items.slice(windowStart, windowEnd),
        startIndex: safeIndex - windowStart
    };
}
