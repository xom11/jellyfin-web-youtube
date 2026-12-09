import { DEFAULT_SHORTS_QUEUE_LIMIT, type ShortCandidateItem } from './shorts';
import { normalizeId } from './platform';

export const SIDE_ZONE_RATIO = 0.25;
export const EDGE_EXCLUSION_TOP_PX = 48;
export const EDGE_EXCLUSION_BOTTOM_PX = 48;
export const SWIPE_LOCK_SLOP_PX = 10;
export const HORIZONTAL_LOCK_RATIO = 1.5;
export const VERTICAL_LOCK_RATIO = 1.4;
export const COMMIT_DISTANCE_RATIO = 0.14;
export const MIN_COMMIT_DISTANCE_PX = 60;
export const COMMIT_VELOCITY_PX_PER_SEC = 950;
export const FLING_MIN_DISTANCE_RATIO = 0.3;
export const BOUNDARY_DAMPING = 0.28;
export const MAX_DRAG_RATIO = 0.45;
export const MIN_AUTO_ADVANCE_LEAD_SEC = 0.22;
export const AUTO_ADVANCE_LEAD_PER_RATE_SEC = 0.3;
export const MAX_AUTO_ADVANCE_DURATION_FRACTION = 0.25;

export type SwipeAxis = 'none' | 'horizontal' | 'vertical';
export type SwipeOutcome = 'next' | 'prev' | 'cancel';
export type SwipeHintState =
    | 'drag-next'
    | 'release-next'
    | 'boundary-last'
    | 'drag-prev'
    | 'release-prev'
    | 'boundary-first'
    | null;

export type ShortsEndMode = 'auto-next' | 'loop';
export type ShortsEndAction = 'auto-next' | 'loop';

export interface ShortsEndPolicyInput {
    mode: ShortsEndMode;
    hasNext: boolean;
}

/**
 * Checks whether a touch/pointer start point falls inside the center 50% horizontal zone
 * and outside top/bottom system-bar/scrubber safe margins.
 */
export function isPointInCenterSwipeZone(
    clientX: number,
    clientY: number,
    viewportWidth: number,
    viewportHeight: number
): boolean {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || viewportWidth <= 0) {
        return false;
    }

    const leftEdge = viewportWidth * SIDE_ZONE_RATIO;
    const rightEdge = viewportWidth * (1 - SIDE_ZONE_RATIO);
    if (clientX < leftEdge || clientX > rightEdge) {
        return false;
    }

    if (viewportHeight >= 200) {
        if (clientY < EDGE_EXCLUSION_TOP_PX || clientY > viewportHeight - EDGE_EXCLUSION_BOTTOM_PX) {
            return false;
        }
    }

    return true;
}

/**
 * Resolves the dominant swipe axis once finger movement exceeds touch slop.
 */
export function resolveSwipeAxis(deltaX: number, deltaY: number): SwipeAxis {
    const absX = Math.abs(deltaX);
    const absY = Math.abs(deltaY);
    if (Math.max(absX, absY) < SWIPE_LOCK_SLOP_PX) {
        return 'none';
    }
    if (absX > absY * HORIZONTAL_LOCK_RATIO) {
        return 'horizontal';
    }
    if (absY > absX * VERTICAL_LOCK_RATIO) {
        return 'vertical';
    }
    return 'none';
}

/**
 * Returns the vertical commit distance threshold in pixels for a given viewport height.
 */
export function getCommitThresholdPx(viewportHeight: number): number {
    const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800;
    return Math.max(MIN_COMMIT_DISTANCE_PX, safeHeight * COMMIT_DISTANCE_RATIO);
}

/**
 * Returns whether the vertical drag distance has crossed the commit threshold.
 */
export function hasReachedCommitThreshold(rawDeltaY: number, viewportHeight: number): boolean {
    return Math.abs(rawDeltaY) >= getCommitThresholdPx(viewportHeight);
}

/**
 * Computes damped vertical drag translation in pixels, resisting over-drag at queue boundaries.
 */
export function computeDragTranslation(
    rawDeltaY: number,
    viewportHeight: number,
    hasPrevious: boolean,
    hasNext: boolean
): number {
    if (!Number.isFinite(rawDeltaY) || rawDeltaY === 0) {
        return 0;
    }

    let damped = rawDeltaY;
    if ((rawDeltaY < 0 && !hasNext) || (rawDeltaY > 0 && !hasPrevious)) {
        damped = rawDeltaY * BOUNDARY_DAMPING;
    }

    const safeHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800;
    const maxDrag = Math.max(1, safeHeight * MAX_DRAG_RATIO);
    return Math.max(-maxDrag, Math.min(maxDrag, damped));
}

/**
 * Computes vertical velocity in pixels per second from two drag samples.
 */
export function computeSwipeVelocityPxPerSec(deltaY: number, deltaMs: number): number {
    if (!Number.isFinite(deltaY) || !Number.isFinite(deltaMs) || deltaMs <= 0) {
        return 0;
    }
    return (deltaY / deltaMs) * 1000;
}

/**
 * Decides whether releasing a vertical drag commits to next/prev Short or snaps back.
 */
export function resolveSwipeOutcome(
    rawDeltaY: number,
    velocityYPxPerSec: number,
    viewportHeight: number,
    hasPrevious: boolean,
    hasNext: boolean
): SwipeOutcome {
    const threshold = getCommitThresholdPx(viewportHeight);
    const minFlingDist = threshold * FLING_MIN_DISTANCE_RATIO;

    const isNextByDist = rawDeltaY <= -threshold;
    const isNextByFling = velocityYPxPerSec <= -COMMIT_VELOCITY_PX_PER_SEC && rawDeltaY < -minFlingDist;
    if (hasNext && (isNextByDist || isNextByFling)) {
        return 'next';
    }

    const isPrevByDist = rawDeltaY >= threshold;
    const isPrevByFling = velocityYPxPerSec >= COMMIT_VELOCITY_PX_PER_SEC && rawDeltaY > minFlingDist;
    if (hasPrevious && (isPrevByDist || isPrevByFling)) {
        return 'prev';
    }

    return 'cancel';
}

/**
 * Resolves the top swipe hint state shown while dragging vertically in the center zone.
 */
export function resolveSwipeHintState(
    rawDeltaY: number,
    viewportHeight: number,
    hasPrevious: boolean,
    hasNext: boolean
): SwipeHintState {
    if (!Number.isFinite(rawDeltaY) || Math.abs(rawDeltaY) < SWIPE_LOCK_SLOP_PX) {
        return null;
    }

    const ready = hasReachedCommitThreshold(rawDeltaY, viewportHeight);
    if (rawDeltaY < 0) {
        if (!hasNext) {
            return 'boundary-last';
        }
        return ready ? 'release-next' : 'drag-next';
    }

    if (!hasPrevious) {
        return 'boundary-first';
    }
    return ready ? 'release-prev' : 'drag-prev';
}

/**
 * Resolves end-of-Short action, matching Android Shorts policy:
 * advance when Auto-next is active and another clip exists; otherwise loop the current Short.
 */
export function resolveShortsEndAction(input: ShortsEndPolicyInput): ShortsEndAction {
    if (input.mode === 'auto-next' && input.hasNext) {
        return 'auto-next';
    }
    return 'loop';
}

/**
 * Computes how early before duration end `timeupdate` should trigger auto-next,
 * scaling with playbackRate so high speeds (2x-4x) do not skip the trigger window.
 */
export function computeAutoAdvanceLeadSeconds(playbackRate: number): number {
    const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ?
        Math.min(4, Math.max(0.25, playbackRate)) :
        1;
    return Math.max(MIN_AUTO_ADVANCE_LEAD_SEC, AUTO_ADVANCE_LEAD_PER_RATE_SEC * safeRate);
}

/**
 * Checks whether playback position is within the adaptive auto-advance lead window.
 */
export function isNearEndOfShort(
    currentTime: number,
    duration: number,
    playbackRate = 1
): boolean {
    if (!Number.isFinite(duration) || duration <= 0.5 || !Number.isFinite(currentTime) || currentTime < 0) {
        return false;
    }

    const lead = Math.min(
        duration * MAX_AUTO_ADVANCE_DURATION_FRACTION,
        computeAutoAdvanceLeadSeconds(playbackRate)
    );
    return currentTime >= duration - lead;
}

/**
 * Builds the ordered list of sibling Shorts to append after the currently playing single Short
 * (items after current first, followed by wrapped earlier items), excluding the current item itself.
 */
export function buildSiblingQueueTail<T extends ShortCandidateItem>(
    orderedShorts: readonly T[],
    currentItemId: string | null | undefined,
    maxAdditional = DEFAULT_SHORTS_QUEUE_LIMIT - 1
): T[] {
    const normCurrent = normalizeId(currentItemId);
    if (!normCurrent || orderedShorts.length <= 1 || maxAdditional <= 0) {
        return [];
    }

    const deduped: T[] = [];
    const seen = new Set<string>();
    for (const item of orderedShorts) {
        const nid = normalizeId(item.Id);
        if (!nid || seen.has(nid)) {
            continue;
        }
        seen.add(nid);
        deduped.push(item);
    }

    const currentIdx = deduped.findIndex(item => normalizeId(item.Id) === normCurrent);
    if (currentIdx === -1) {
        return deduped.slice(0, maxAdditional);
    }

    const after = deduped.slice(currentIdx + 1);
    const before = deduped.slice(0, currentIdx);
    return [...after, ...before].slice(0, maxAdditional);
}
