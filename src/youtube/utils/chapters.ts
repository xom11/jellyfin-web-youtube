export interface NormalizedChapterSegment {
    index: number;
    apiIndex: number;
    name: string;
    startTicks: number;
    endTicks: number;
    imageTag: string;
}

export interface RawChapterInput {
    Name?: string | null;
    StartPositionTicks?: number | null;
    ImageTag?: string | null;
}

const INTRO_SNAP_THRESHOLD_TICKS = 20000000;
const MIN_SEGMENT_SPACING_TICKS = 1000000;
const TAIL_DROP_MARGIN_TICKS = 500000;
const MAX_START_MARGIN_TICKS = 1000000;

interface DraftSegment {
    apiIndex: number;
    name: string;
    startTicks: number;
    imageTag: string;
}

function buildCandidates(
    rawChapters: RawChapterInput[],
    runTimeTicks: number,
    partPrefix: string
): DraftSegment[] {
    const tailCutoff = runTimeTicks - TAIL_DROP_MARGIN_TICKS;
    const maxStart = runTimeTicks - MAX_START_MARGIN_TICKS;
    const candidates: DraftSegment[] = [];

    for (let i = 0; i < rawChapters.length; i++) {
        const chapter = rawChapters[i];
        if (!chapter) {
            continue;
        }

        const rawStart = typeof chapter.StartPositionTicks === 'number'
            && Number.isFinite(chapter.StartPositionTicks) ?
            chapter.StartPositionTicks :
            0;

        if (rawStart >= tailCutoff) {
            continue;
        }

        const clampedStart = Math.max(0, Math.min(rawStart, maxStart));
        const name = (chapter.Name || '').trim() || `${partPrefix} ${i + 1}`;
        const imageTag = (chapter.ImageTag || '').trim();

        candidates.push({
            apiIndex: i,
            name,
            startTicks: clampedStart,
            imageTag
        });
    }

    candidates.sort((a, b) => (a.startTicks !== b.startTicks ? a.startTicks - b.startTicks : a.apiIndex - b.apiIndex));
    return candidates;
}

function filterSegments(
    candidates: DraftSegment[],
    introLabel: string,
    tailCutoff: number
): DraftSegment[] {
    if (candidates[0].startTicks <= INTRO_SNAP_THRESHOLD_TICKS) {
        candidates[0].startTicks = 0;
    } else {
        candidates.unshift({
            apiIndex: -1,
            name: introLabel,
            startTicks: 0,
            imageTag: ''
        });
    }

    const filtered: DraftSegment[] = [];
    for (const candidate of candidates) {
        if (candidate.startTicks >= tailCutoff) {
            continue;
        }

        const prev = filtered.length > 0 ? filtered[filtered.length - 1] : null;
        if (prev && (prev.name === candidate.name || candidate.startTicks - prev.startTicks < MIN_SEGMENT_SPACING_TICKS)) {
            continue;
        }

        filtered.push(candidate);
    }

    return filtered;
}

export function normalizeChapters(
    rawChapters: RawChapterInput[] | null | undefined,
    runTimeTicks: number,
    labels?: {
        intro?: string;
        partPrefix?: string;
    }
): NormalizedChapterSegment[] {
    if (
        !rawChapters
        || rawChapters.length < 2
        || typeof runTimeTicks !== 'number'
        || !Number.isFinite(runTimeTicks)
        || runTimeTicks <= MAX_START_MARGIN_TICKS
    ) {
        return [];
    }

    const introLabel = (labels?.intro || '').trim() || 'Intro';
    const partPrefix = (labels?.partPrefix || '').trim() || 'Part';
    const candidates = buildCandidates(rawChapters, runTimeTicks, partPrefix);

    if (candidates.length === 0) {
        return [];
    }

    const filtered = filterSegments(candidates, introLabel, runTimeTicks - TAIL_DROP_MARGIN_TICKS);
    if (filtered.length < 2) {
        return [];
    }

    return filtered.map((current, i) => {
        const next = i < filtered.length - 1 ? filtered[i + 1] : null;
        return {
            index: i,
            apiIndex: current.apiIndex,
            name: current.name,
            startTicks: current.startTicks,
            endTicks: next ? next.startTicks : runTimeTicks,
            imageTag: current.imageTag
        };
    });
}

export function findChapterIndexByTicks(
    segments: NormalizedChapterSegment[],
    ticks: number
): number {
    if (!segments || segments.length === 0) {
        return -1;
    }

    if (!Number.isFinite(ticks) || ticks <= segments[0].startTicks) {
        return 0;
    }

    let matched = 0;
    for (let i = 0; i < segments.length; i++) {
        if (ticks >= segments[i].startTicks) {
            matched = i;
        } else {
            break;
        }
    }

    return matched;
}
