import { describe, expect, it } from 'vitest';

import {
    BOUNDARY_DAMPING,
    buildSiblingQueueTail,
    computeAutoAdvanceLeadSeconds,
    computeDragTranslation,
    computeSwipeVelocityPxPerSec,
    getCommitThresholdPx,
    hasReachedCommitThreshold,
    isNearEndOfShort,
    isPointInCenterSwipeZone,
    resolveShortsEndAction,
    resolveSwipeAxis,
    resolveSwipeHintState,
    resolveSwipeOutcome
} from '../shortsPlayer';

describe('shortsPlayer geometry and policy helpers', () => {
    it('identifies the center 50% horizontal swipe zone with safe top/bottom margins', () => {
        // 400x800 portrait phone: center is [100..300], safe Y is [48..752]
        expect(isPointInCenterSwipeZone(200, 400, 400, 800)).toBe(true);
        expect(isPointInCenterSwipeZone(100, 400, 400, 800)).toBe(true);
        expect(isPointInCenterSwipeZone(300, 400, 400, 800)).toBe(true);

        // Left & right 25% side zones excluded
        expect(isPointInCenterSwipeZone(99, 400, 400, 800)).toBe(false);
        expect(isPointInCenterSwipeZone(301, 400, 400, 800)).toBe(false);

        // Top & bottom edge exclusion margins
        expect(isPointInCenterSwipeZone(200, 20, 400, 800)).toBe(false);
        expect(isPointInCenterSwipeZone(200, 780, 400, 800)).toBe(false);
    });

    it('locks vertical vs horizontal swipe axis cleanly', () => {
        expect(resolveSwipeAxis(4, 5)).toBe('none');
        expect(resolveSwipeAxis(30, 10)).toBe('horizontal');
        expect(resolveSwipeAxis(10, -30)).toBe('vertical');
        expect(resolveSwipeAxis(20, 20)).toBe('none');
    });

    it('applies boundary damping and max drag clamping', () => {
        expect(computeDragTranslation(-100, 800, true, true)).toBe(-100);
        expect(computeDragTranslation(-100, 800, true, false)).toBeCloseTo(-100 * BOUNDARY_DAMPING);
        expect(computeDragTranslation(100, 800, false, true)).toBeCloseTo(100 * BOUNDARY_DAMPING);
        expect(computeDragTranslation(-600, 800, true, true)).toBe(-360);
    });

    it('commits by viewport-relative distance or fast fling velocity', () => {
        expect(getCommitThresholdPx(400)).toBe(60);
        expect(getCommitThresholdPx(900)).toBeCloseTo(126);
        expect(hasReachedCommitThreshold(-130, 900)).toBe(true);
        expect(hasReachedCommitThreshold(-100, 900)).toBe(false);

        // Distance commit
        expect(resolveSwipeOutcome(-120, -200, 800, true, true)).toBe('next');
        expect(resolveSwipeOutcome(120, 200, 800, true, true)).toBe('prev');

        // Velocity fling commit (distance 45px >= 0.3 * 112px = 33.6px, velocity >= 950px/s)
        expect(computeSwipeVelocityPxPerSec(-50, 40)).toBe(-1250);
        expect(resolveSwipeOutcome(-45, -1100, 800, true, true)).toBe('next');
        expect(resolveSwipeOutcome(45, 1100, 800, true, true)).toBe('prev');

        // Tiny flick below min fling distance cancels
        expect(resolveSwipeOutcome(-15, -1500, 800, true, true)).toBe('cancel');

        // Respects boundaries
        expect(resolveSwipeOutcome(-150, -1200, 800, true, false)).toBe('cancel');
        expect(resolveSwipeOutcome(150, 1200, 800, false, true)).toBe('cancel');
    });

    it('resolves swipe hint states for drag, release, and queue boundaries', () => {
        expect(resolveSwipeHintState(-5, 800, true, true)).toBeNull();
        expect(resolveSwipeHintState(-50, 800, true, true)).toBe('drag-next');
        expect(resolveSwipeHintState(-130, 800, true, true)).toBe('release-next');
        expect(resolveSwipeHintState(-130, 800, true, false)).toBe('boundary-last');
        expect(resolveSwipeHintState(50, 800, true, true)).toBe('drag-prev');
        expect(resolveSwipeHintState(130, 800, true, true)).toBe('release-prev');
        expect(resolveSwipeHintState(130, 800, false, true)).toBe('boundary-first');
    });

    it('resolves Auto-next vs Loop end-of-clip policy and loops last clip safely', () => {
        expect(resolveShortsEndAction({ mode: 'auto-next', hasNext: true })).toBe('auto-next');
        expect(resolveShortsEndAction({ mode: 'auto-next', hasNext: false })).toBe('loop');
        expect(resolveShortsEndAction({ mode: 'loop', hasNext: true })).toBe('loop');
        expect(resolveShortsEndAction({ mode: 'loop', hasNext: false })).toBe('loop');
    });

    it('scales auto-advance lead time with playbackRate without firing early on tiny clips', () => {
        expect(computeAutoAdvanceLeadSeconds(0.5)).toBeCloseTo(0.22);
        expect(computeAutoAdvanceLeadSeconds(1)).toBeCloseTo(0.3);
        expect(computeAutoAdvanceLeadSeconds(2)).toBeCloseTo(0.6);
        expect(computeAutoAdvanceLeadSeconds(4)).toBeCloseTo(1.2);

        // 30s clip at 2x triggers at 29.4s
        expect(isNearEndOfShort(29.3, 30, 2)).toBe(false);
        expect(isNearEndOfShort(29.45, 30, 2)).toBe(true);

        // 30s clip at 4x triggers at 28.8s
        expect(isNearEndOfShort(28.7, 30, 4)).toBe(false);
        expect(isNearEndOfShort(28.85, 30, 4)).toBe(true);

        // Very short 2s clip at 4x clamps lead to 25% (0.5s -> triggers at 1.5s, not at 0.8s)
        expect(isNearEndOfShort(1.0, 2, 4)).toBe(false);
        expect(isNearEndOfShort(1.55, 2, 4)).toBe(true);
    });

    it('builds sibling Shorts queue tail excluding current item and wrapping earlier items', () => {
        const items = [
            { Id: 's1' },
            { Id: 's2' },
            { Id: 's3' },
            { Id: 's4' },
            { Id: 's2' } // duplicate
        ];
        expect(buildSiblingQueueTail(items, 's2').map(i => i.Id)).toEqual(['s3', 's4', 's1']);
        expect(buildSiblingQueueTail(items, 's1', 2).map(i => i.Id)).toEqual(['s2', 's3']);
        expect(buildSiblingQueueTail([{ Id: 's1' }], 's1')).toEqual([]);
    });
});
