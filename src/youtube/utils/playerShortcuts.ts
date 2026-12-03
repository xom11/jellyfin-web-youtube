import { findChapterIndexByTicks, type NormalizedChapterSegment } from './chapters';

export const TICKS_PER_SECOND = 10_000_000;
const CHAPTER_RESTART_THRESHOLD_TICKS = 3 * TICKS_PER_SECOND;
const SEEK_END_MARGIN_TICKS = 5_000_000;

export function computeRelativeSeekTicks(
    currentTicks: number,
    deltaSeconds: number,
    runtimeTicks?: number | null
): number {
    const safeCurrent = Number.isFinite(currentTicks) && currentTicks > 0 ? Math.floor(currentTicks) : 0;
    const rawTarget = safeCurrent + Math.round(deltaSeconds * TICKS_PER_SECOND);
    if (rawTarget <= 0) {
        return 0;
    }

    if (typeof runtimeTicks === 'number' && Number.isFinite(runtimeTicks) && runtimeTicks > 0) {
        const safeMax = runtimeTicks > SEEK_END_MARGIN_TICKS ?
            Math.floor(runtimeTicks - SEEK_END_MARGIN_TICKS) :
            Math.floor(runtimeTicks);
        return Math.min(rawTarget, safeMax);
    }

    return rawTarget;
}

export interface ChapterJumpTarget {
    targetTicks: number;
    chapterName: string;
}

export function computeChapterJumpTarget(
    segments: NormalizedChapterSegment[],
    currentTicks: number,
    direction: 'prev' | 'next'
): ChapterJumpTarget | null {
    if (!Array.isArray(segments) || segments.length === 0) {
        return null;
    }

    const idx = Math.max(0, findChapterIndexByTicks(segments, currentTicks));
    const currentSeg = segments[idx];

    if (direction === 'next') {
        if (idx + 1 >= segments.length) {
            return null;
        }
        const nextSeg = segments[idx + 1];
        return {
            targetTicks: nextSeg.startTicks,
            chapterName: nextSeg.name
        };
    }

    if (currentTicks - currentSeg.startTicks > CHAPTER_RESTART_THRESHOLD_TICKS || idx === 0) {
        return {
            targetTicks: currentSeg.startTicks,
            chapterName: currentSeg.name
        };
    }

    const prevSeg = segments[idx - 1];
    return {
        targetTicks: prevSeg.startTicks,
        chapterName: prevSeg.name
    };
}

export interface SubtitleStreamCandidate {
    Index?: number | null;
    DisplayTitle?: string | null;
    Title?: string | null;
    Language?: string | null;
    IsDefault?: boolean | null;
}

export interface SubtitleToggleResult {
    nextIndex: number;
    label: string;
}

export function pickSubtitleToggleTarget(
    streams: SubtitleStreamCandidate[] | null | undefined,
    currentIndex: number | null | undefined,
    rememberedIndex?: number | null
): SubtitleToggleResult | null {
    if (!Array.isArray(streams) || streams.length === 0) {
        return null;
    }

    const validStreams = streams.filter(
        s => typeof s?.Index === 'number' && Number.isFinite(s.Index) && s.Index >= 0
    );
    if (validStreams.length === 0) {
        return null;
    }

    const cur = typeof currentIndex === 'number' && Number.isFinite(currentIndex) ? currentIndex : -1;
    if (cur >= 0) {
        return {
            nextIndex: -1,
            label: 'CC Off'
        };
    }

    let chosen: SubtitleStreamCandidate | undefined;
    if (typeof rememberedIndex === 'number' && Number.isFinite(rememberedIndex) && rememberedIndex >= 0) {
        chosen = validStreams.find(s => s.Index === rememberedIndex);
    }
    if (!chosen) {
        chosen = validStreams.find(s => Boolean(s.IsDefault)) || validStreams[0];
    }

    const label = (chosen.DisplayTitle || chosen.Title || chosen.Language || 'CC On').trim();
    return {
        nextIndex: chosen.Index!,
        label: label || 'CC On'
    };
}
