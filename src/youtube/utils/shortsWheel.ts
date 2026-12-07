export type ShortNavDirection = 'prev' | 'next';

export interface WheelSample {
    deltaX: number;
    deltaY: number;
    deltaMode: number;
    timestamp: number;
    viewportHeight?: number;
}

export interface ShortsWheelOptions {
    triggerPx?: number;
    idleResetMs?: number;
    accumResetMs?: number;
    retriggerCooldownMs?: number;
    reverseCooldownMs?: number;
    spikeMinPx?: number;
    spikeRatio?: number;
}

export interface ShortsWheelController {
    consume: (sample: WheelSample) => ShortNavDirection | null;
    reset: () => void;
}

const LINE_DELTA_PX = 40;
const MIN_PAGE_DELTA_PX = 300;
const DEFAULT_VIEWPORT_HEIGHT = 800;

/**
 * Normalizes wheel delta values across pixel, line, and page modes into pixels.
 */
export function normalizeWheelDeltaPx(
    delta: number,
    deltaMode: number,
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT
): number {
    if (!Number.isFinite(delta) || delta === 0) {
        return 0;
    }
    if (deltaMode === 1) {
        return delta * LINE_DELTA_PX;
    }
    if (deltaMode === 2) {
        const safeHeight = Number.isFinite(viewportHeight) ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT;
        return delta * Math.max(MIN_PAGE_DELTA_PX, safeHeight);
    }
    return delta;
}

interface UnlockCheckParams {
    dir: ShortNavDirection;
    lockedDir: ShortNavDirection | null;
    deltaMode: number;
    absDy: number;
    gap: number;
    sinceTrigger: number;
    minAbsSinceTrigger: number;
    idleResetMs: number;
    reverseCooldownMs: number;
    retriggerCooldownMs: number;
    spikeMinPx: number;
    spikeRatio: number;
}

function hasOppositeSign(a: number, b: number): boolean {
    return a !== 0 && ((a > 0 && b < 0) || (a < 0 && b > 0));
}

function shouldUnlock(params: UnlockCheckParams): boolean {
    if (params.gap >= params.idleResetMs && params.sinceTrigger >= params.reverseCooldownMs) {
        return true;
    }
    if (params.dir !== params.lockedDir && params.sinceTrigger >= params.reverseCooldownMs) {
        return true;
    }
    if (params.dir !== params.lockedDir || params.sinceTrigger < params.retriggerCooldownMs) {
        return false;
    }
    if (params.deltaMode !== 0) {
        return true;
    }
    const hasInertiaSpike = params.absDy >= params.spikeMinPx
        && params.absDy > params.minAbsSinceTrigger * params.spikeRatio;
    const hasDistinctFlick = params.gap >= 70 && params.absDy >= 80;
    return hasInertiaSpike || hasDistinctFlick;
}

/**
 * Creates a stateful wheel/trackpad gesture controller that maps one flick or wheel notch
 * to a single Shorts navigation step while ignoring macOS inertia tails.
 */
export function createShortsWheelController(options?: ShortsWheelOptions): ShortsWheelController {
    const triggerPx = options?.triggerPx ?? 50;
    const idleResetMs = options?.idleResetMs ?? 160;
    const accumResetMs = options?.accumResetMs ?? 200;
    const retriggerCooldownMs = options?.retriggerCooldownMs ?? 480;
    const reverseCooldownMs = options?.reverseCooldownMs ?? 280;
    const spikeMinPx = options?.spikeMinPx ?? 32;
    const spikeRatio = options?.spikeRatio ?? 1.8;

    let accum = 0;
    let lastEventAt = 0;
    let locked = false;
    let lockedDir: ShortNavDirection | null = null;
    let lastTriggeredAt = 0;
    let minAbsSinceTrigger = Number.POSITIVE_INFINITY;

    const reset = () => {
        accum = 0;
        lastEventAt = 0;
        locked = false;
        lockedDir = null;
        lastTriggeredAt = 0;
        minAbsSinceTrigger = Number.POSITIVE_INFINITY;
    };

    const tryUnlock = (dir: ShortNavDirection, deltaMode: number, absDy: number, gap: number, now: number): boolean => {
        if (!locked) {
            return true;
        }
        const sinceTrigger = now - lastTriggeredAt;
        const unlocked = shouldUnlock({
            dir,
            lockedDir,
            deltaMode,
            absDy,
            gap,
            sinceTrigger,
            minAbsSinceTrigger,
            idleResetMs,
            reverseCooldownMs,
            retriggerCooldownMs,
            spikeMinPx,
            spikeRatio
        });
        if (!unlocked) {
            if (sinceTrigger >= 100) {
                minAbsSinceTrigger = Math.min(minAbsSinceTrigger, absDy);
            }
            return false;
        }
        locked = false;
        lockedDir = null;
        accum = 0;
        minAbsSinceTrigger = Number.POSITIVE_INFINITY;
        return true;
    };

    const consume = (sample: WheelSample): ShortNavDirection | null => {
        const dx = normalizeWheelDeltaPx(sample.deltaX, sample.deltaMode, sample.viewportHeight);
        const dy = normalizeWheelDeltaPx(sample.deltaY, sample.deltaMode, sample.viewportHeight);
        const now = Number.isFinite(sample.timestamp) ? sample.timestamp : Date.now();
        const gap = lastEventAt > 0 ? Math.max(0, now - lastEventAt) : Number.POSITIVE_INFINITY;
        lastEventAt = now;

        if (dy === 0 || Math.abs(dx) > Math.abs(dy) * 1.2) {
            return null;
        }

        const dir: ShortNavDirection = dy > 0 ? 'next' : 'prev';
        const absDy = Math.abs(dy);
        if (!tryUnlock(dir, sample.deltaMode, absDy, gap, now)) {
            return null;
        }

        if (gap >= accumResetMs || hasOppositeSign(accum, dy)) {
            accum = 0;
        }

        accum += dy;
        if (Math.abs(accum) < triggerPx) {
            return null;
        }

        const triggeredDir: ShortNavDirection = accum > 0 ? 'next' : 'prev';
        locked = true;
        lockedDir = triggeredDir;
        lastTriggeredAt = now;
        minAbsSinceTrigger = absDy;
        accum = 0;
        return triggeredDir;
    };

    return { consume, reset };
}
