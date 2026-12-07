import { describe, expect, it } from 'vitest';

import {
    createShortsWheelController,
    normalizeWheelDeltaPx,
    type ShortNavDirection
} from '../shortsWheel';

describe('shortsWheel controller', () => {
    it('normalizes wheel deltas across pixel, line, and page modes', () => {
        expect(normalizeWheelDeltaPx(0, 0)).toBe(0);
        expect(normalizeWheelDeltaPx(Number.NaN, 1)).toBe(0);
        expect(normalizeWheelDeltaPx(100, 0)).toBe(100);
        expect(normalizeWheelDeltaPx(-3, 1)).toBe(-120);
        expect(normalizeWheelDeltaPx(1, 2, 900)).toBe(900);
        expect(normalizeWheelDeltaPx(-1, 2, 200)).toBe(-300);
    });

    it('triggers next and prev immediately for notched mouse wheels (deltaMode 0)', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1000 })).toBe('next');

        const ctrlPrev = createShortsWheelController();
        expect(ctrlPrev.consume({ deltaX: 0, deltaY: -100, deltaMode: 0, timestamp: 1000 })).toBe('prev');
    });

    it('triggers next and prev immediately for Firefox line-mode mouse wheels (deltaMode 1)', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 3, deltaMode: 1, timestamp: 1000 })).toBe('next');

        const ctrlPrev = createShortsWheelController();
        expect(ctrlPrev.consume({ deltaX: 0, deltaY: -3, deltaMode: 1, timestamp: 1000 })).toBe('prev');
    });

    it('triggers next and prev for page-mode wheels (deltaMode 2)', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 1, deltaMode: 2, timestamp: 1000, viewportHeight: 720 })).toBe('next');

        const ctrlPrev = createShortsWheelController();
        expect(ctrlPrev.consume({ deltaX: 0, deltaY: -1, deltaMode: 2, timestamp: 1000, viewportHeight: 720 })).toBe('prev');
    });

    it('accumulates gentle trackpad deltas within 200ms and resets slow isolated nudges', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 15, deltaMode: 0, timestamp: 1000 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: 20, deltaMode: 0, timestamp: 1025 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: 20, deltaMode: 0, timestamp: 1050 })).toBe('next');

        const slowCtrl = createShortsWheelController();
        expect(slowCtrl.consume({ deltaX: 0, deltaY: 30, deltaMode: 0, timestamp: 1000 })).toBeNull();
        expect(slowCtrl.consume({ deltaX: 0, deltaY: 30, deltaMode: 0, timestamp: 1210 })).toBeNull();
        expect(slowCtrl.consume({ deltaX: 0, deltaY: 30, deltaMode: 0, timestamp: 1420 })).toBeNull();
    });

    it('advances only once during a single macOS trackpad flick with a 1500ms inertia tail', () => {
        const ctrl = createShortsWheelController();
        const triggers: ShortNavDirection[] = [];

        // Initial flick + 1500ms decaying tail every 16ms
        for (let t = 0; t <= 1500; t += 16) {
            const dy = t === 0 ? 75 : Math.max(1, Math.round(52 * Math.exp(-t / 240)));
            const dir = ctrl.consume({ deltaX: 0, deltaY: dy, deltaMode: 0, timestamp: 1000 + t });
            if (dir) {
                triggers.push(dir);
            }
        }

        expect(triggers).toEqual(['next']);
    });

    it('advances on a second flick after inertia stops (gap >= 160ms)', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 80, deltaMode: 0, timestamp: 1000 })).toBe('next');
        expect(ctrl.consume({ deltaX: 0, deltaY: 18, deltaMode: 0, timestamp: 1016 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: 8, deltaMode: 0, timestamp: 1120 })).toBeNull();

        // Next flick after >160ms idle gap and >=280ms since trigger
        expect(ctrl.consume({ deltaX: 0, deltaY: 70, deltaMode: 0, timestamp: 1320 })).toBe('next');
    });

    it('advances on a strong same-direction flick inside the inertia tail after 480ms', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 72, deltaMode: 0, timestamp: 1000 })).toBe('next');

        for (let t = 16; t < 480; t += 16) {
            const dy = t < 120 ? 22 : 6;
            expect(ctrl.consume({ deltaX: 0, deltaY: dy, deltaMode: 0, timestamp: 1000 + t })).toBeNull();
        }

        // Sharp spike from 6px tail to 50px after 480ms unlocks and immediately triggers next
        expect(ctrl.consume({ deltaX: 0, deltaY: 50, deltaMode: 0, timestamp: 1480 })).toBe('next');
    });

    it('reverses direction cleanly after reverseCooldownMs (280ms)', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 80, deltaMode: 0, timestamp: 1000 })).toBe('next');
        expect(ctrl.consume({ deltaX: 0, deltaY: -80, deltaMode: 0, timestamp: 1180 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: -80, deltaMode: 0, timestamp: 1300 })).toBe('prev');
    });

    it('debounces rapid notched wheel clicks within 200ms and allows the next notch after 320ms', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1000 })).toBe('next');
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1190 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1510 })).toBe('next');
    });

    it('ignores primarily horizontal wheel gestures', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 120, deltaY: 80, deltaMode: 0, timestamp: 1000 })).toBeNull();
        expect(ctrl.consume({ deltaX: -90, deltaY: -60, deltaMode: 0, timestamp: 1020 })).toBeNull();
    });

    it('clears lock and accumulated delta on reset()', () => {
        const ctrl = createShortsWheelController();
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1000 })).toBe('next');
        expect(ctrl.consume({ deltaX: 0, deltaY: 100, deltaMode: 0, timestamp: 1050 })).toBeNull();

        ctrl.reset();
        expect(ctrl.consume({ deltaX: 0, deltaY: 30, deltaMode: 0, timestamp: 1060 })).toBeNull();
        expect(ctrl.consume({ deltaX: 0, deltaY: 25, deltaMode: 0, timestamp: 1080 })).toBe('next');
    });
});
